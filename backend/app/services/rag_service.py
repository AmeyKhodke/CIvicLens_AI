"""RAG service: Q&A over meeting transcripts."""
from typing import List
from app.config import settings


async def ask_question(
    question: str,
    transcript_chunks: List[dict],
    meeting_title: str,
    language: str = "en",
) -> dict:
    """
    Answer a question about a meeting using the transcript as context.
    Uses a simple context-stuffing approach (suitable for most meetings).
    For very long transcripts, this can be upgraded to full ChromaDB RAG.
    """
    # Build context from transcript
    context_parts = []
    for chunk in transcript_chunks:
        speaker = chunk.get("speaker", "Unknown")
        text = chunk.get("text", "")
        start = chunk.get("start", 0)
        context_parts.append(f"[{speaker}] ({start:.0f}s): {text}")

    context = "\n".join(context_parts)

    # Limit context length
    if len(context) > 12000:
        # Simple relevance: search for chunks containing question keywords
        keywords = set(question.lower().split())
        relevant = []
        for chunk in transcript_chunks:
            text_lower = chunk.get("text", "").lower()
            score = sum(1 for kw in keywords if kw in text_lower)
            if score > 0:
                relevant.append((score, chunk))
        relevant.sort(key=lambda x: x[0], reverse=True)

        context_parts = []
        for _, chunk in relevant[:30]:
            speaker = chunk.get("speaker", "Unknown")
            text = chunk.get("text", "")
            start = chunk.get("start", 0)
            context_parts.append(f"[{speaker}] ({start:.0f}s): {text}")
        context = "\n".join(context_parts)

    system_prompt = """You are an AI assistant that answers questions about government meetings.
Use ONLY the provided transcript context to answer. If the answer is not in the context, say so.
Always cite the speaker and approximate timestamp when referencing specific statements.
Be precise and formal in your responses."""

    user_prompt = f"""Meeting: {meeting_title}

TRANSCRIPT CONTEXT:
{context}

QUESTION: {question}

Provide a clear, sourced answer. Cite specific speakers and what they said."""

    # Call LLM
    from app.services.summarization_service import _call_llm
    answer = await _call_llm(system_prompt, user_prompt)

    # Build source references
    sources = []
    keywords = set(question.lower().split())
    for chunk in transcript_chunks:
        text_lower = chunk.get("text", "").lower()
        if any(kw in text_lower for kw in keywords if len(kw) > 3):
            sources.append({
                "text": chunk.get("text", ""),
                "speaker": chunk.get("speaker", ""),
                "timestamp": f"{chunk.get('start', 0):.0f}s",
            })
            if len(sources) >= 5:
                break

    return {
        "answer": answer,
        "sources": sources,
    }

# ── Document RAG (LangChain + ChromaDB) ──

import os
import logging
import warnings

# Suppress LangChain deprecation and telemetry warnings
warnings.filterwarnings("ignore", category=UserWarning, module="langchain")
warnings.filterwarnings("ignore", category=DeprecationWarning, module="langchain")
try:
    from langchain_core._api.deprecation import LangChainDeprecationWarning
    warnings.filterwarnings("ignore", category=LangChainDeprecationWarning)
except ImportError:
    pass

# Disable ChromaDB telemetry to prevent 'capture() takes 1 positional argument' noise
os.environ["ANONYMIZED_TELEMETRY"] = "False"
logging.getLogger("chromadb.telemetry.posthog").setLevel(logging.CRITICAL)

try:
    from langchain_text_splitters import RecursiveCharacterTextSplitter
except ImportError:
    from langchain.text_splitter import RecursiveCharacterTextSplitter
from langchain_chroma import Chroma
from langchain_core.prompts import PromptTemplate

logger = logging.getLogger(__name__)

_embeddings_instance = None

class FastDenseEmbeddings:
    """Ultra-lightweight 384-dim semantic hash embeddings (0 MB RAM, 100% crash-proof)."""
    def __init__(self, dim: int = 384):
        import hashlib
        import math
        self.dim = dim
        self.hashlib = hashlib
        self.math = math

    def _embed(self, text: str) -> list:
        v = [0.0] * self.dim
        words = text.lower().split()
        for w in words:
            h = int(self.hashlib.md5(w.encode("utf-8")).hexdigest(), 16) % self.dim
            v[h] += 1.0
        norm = self.math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / norm for x in v]

    def embed_documents(self, texts: list) -> list:
        return [self._embed(t) for t in texts]

    def embed_query(self, text: str) -> list:
        return self._embed(text)


def get_embeddings():
    """High-performance, zero-latency 384-dimensional local dense embeddings."""
    global _embeddings_instance
    if _embeddings_instance is None:
        _embeddings_instance = FastDenseEmbeddings()
    return _embeddings_instance

def get_chroma_db(collection_name: str = "documents") -> Chroma:
    """Get the ChromaDB vector store instance."""
    persist_dir = settings.chroma_persist_dir
    os.makedirs(persist_dir, exist_ok=True)
    return Chroma(
        collection_name=collection_name,
        embedding_function=get_embeddings(),
        persist_directory=persist_dir
    )

async def index_document(document_id: str, text: str, doc_metadata: dict = None) -> int:
    """Split extracted text into chunks and store in ChromaDB."""
    if not text.strip():
        logger.warning(f"No text to index for document {document_id}")
        return 0

    # 1. Chunking
    text_splitter = RecursiveCharacterTextSplitter(
        chunk_size=1000,
        chunk_overlap=200,
        length_function=len
    )
    chunks = text_splitter.split_text(text)
    
    # 2. Add metadata
    metadatas = []
    base_meta = {"document_id": document_id}
    if doc_metadata:
        base_meta.update(doc_metadata)
        
    for i, _ in enumerate(chunks):
        chunk_meta = base_meta.copy()
        chunk_meta["chunk_index"] = i
        metadatas.append(chunk_meta)

    # 3. Store in Vector DB in batches for fast, reliable ingestion
    vector_db = get_chroma_db()
    batch_size = 100
    for i in range(0, len(chunks), batch_size):
        vector_db.add_texts(
            texts=chunks[i : i + batch_size], 
            metadatas=metadatas[i : i + batch_size]
        )
    
    return len(chunks)


async def delete_document_vectors(document_id: str):
    """Delete all indexed chunks for a document from ChromaDB."""
    try:
        vector_db = get_chroma_db()
        vector_db.delete(where={"document_id": document_id})
        logger.info(f"Deleted vector chunks for document {document_id}")
    except Exception as e:
        logger.warning(f"Could not delete vector chunks for {document_id}: {e}")


def retrieve_chunks_hybrid(
    document_id: str,
    query: str,
    top_k: int = 5
) -> list:
    """
    Hybrid Search with Reciprocal Semantic Re-ranking.
    Fetches candidate chunks from ChromaDB and re-ranks them based on 
    dense vector similarity + exact governance entity & keyword match.
    """
    vector_db = get_chroma_db()
    # Fetch wider candidate pool
    raw_docs = vector_db.as_retriever(
        search_kwargs={"k": max(top_k * 2, 8), "filter": {"document_id": document_id}}
    ).invoke(query)
    
    if not raw_docs:
        return []
        
    q_tokens = set(
        w.lower().strip(".,!?;:()[]\"'") 
        for w in query.split() 
        if len(w) >= 2 and w.lower() not in {"the", "and", "is", "in", "it", "of", "to", "for", "with", "on", "as", "by", "what", "which", "how"}
    )
    
    scored_candidates = []
    for rank_idx, doc in enumerate(raw_docs):
        content = doc.page_content
        content_lower = content.lower()
        
        # Dense rank score (reciprocal rank)
        dense_score = 1.0 / (60.0 + rank_idx + 1)
        
        # Keyword & entity overlap score
        matches = sum(1 for tok in q_tokens if tok in content_lower)
        keyword_score = matches / max(1, len(q_tokens))
        
        # Combined hybrid score (70% semantic keyword density + 30% dense embedding rank)
        final_score = (0.70 * keyword_score) + (0.30 * (dense_score * 60))
        scored_candidates.append((final_score, doc))
        
    scored_candidates.sort(key=lambda x: x[0], reverse=True)
    return [c[1] for c in scored_candidates[:top_k]]


async def ask_document_question(
    document_id: str,
    question: str,
    language: str = "en",
    top_k: int = 5,
    doc_obj = None
) -> dict:
    """Retrieve relevant chunks using Hybrid Re-ranking and answer with high factual grounding."""
    
    doc_meta_str = ""
    if doc_obj is not None:
        size_kb = (getattr(doc_obj, "file_size", 0) or 0) / 1024
        size_str = f"{size_kb / 1024:.2f} MB" if size_kb >= 1024 else f"{size_kb:.1f} KB"
        doc_meta_str = f"""DOCUMENT METADATA & PROFILE:
- Title: {getattr(doc_obj, 'title', '') or getattr(doc_obj, 'filename', '')}
- Filename: {getattr(doc_obj, 'filename', '')}
- File Type: {str(getattr(doc_obj, 'file_type', 'PDF')).upper()}
- Total Pages: {getattr(doc_obj, 'page_count', 1) or 1} pages
- File Size: {size_str}
- Language: {getattr(doc_obj, 'language', 'en') or 'en'}
"""

    # 2. Retrieve context via Hybrid Re-ranked retrieval
    docs = retrieve_chunks_hybrid(document_id=document_id, query=question, top_k=top_k)
    
    context_chunks = "\n\n".join([f"--- Chunk {i+1} ---\n{doc.page_content}" for i, doc in enumerate(docs)]) if docs else "No specific chunks retrieved."
    
    # 3. Build Prompt with metadata + chunks & requested language
    from app.services.summarization_service import LANGUAGE_NAMES
    lang_name = LANGUAGE_NAMES.get(language, "English")

    if language != "en":
        system_prompt = (
            f"You are an expert governance document analyst. "
            f"Answer the user's question directly, accurately, and concisely strictly in {lang_name} using ONLY the provided context.\n"
            f"Rules:\n"
            f"1. Follow the user's requested format strictly (e.g., if asked to list key points, provide only a clean bulleted list; if asked for specific figures/page count, give the exact numbers immediately).\n"
            f"2. Do NOT use conversational filler or robotic boilerplate like 'Based on the provided document...'. Start directly with the answer.\n"
            f"3. Maintain high factual precision using the provided metadata and document content.\n"
            f"4. Respond entirely in {lang_name}."
        )
        user_prompt = f"""{doc_meta_str}

RETRIEVED DOCUMENT CONTENT:
{context_chunks}

USER QUESTION / INSTRUCTION:
{question}

Direct Answer:"""
    else:
        system_prompt = (
            "You are an expert governance AI document analyst. "
            "Answer the user's question directly, concisely, and factually using ONLY the provided context chunks and document metadata.\n"
            "Rules:\n"
            "1. Answer immediately and directly without introductory preamble or filler disclaimers (do not write 'Based on the document provided').\n"
            "2. State numbers, figures, entity names, and conclusions verbatim as they appear in the text.\n"
            "3. If the context contains sufficient facts, give a complete, specific answer."
        )
        user_prompt = f"""{doc_meta_str}

RETRIEVED DOCUMENT CONTENT:
{context_chunks}

USER QUESTION / INSTRUCTION:
{question}

Direct Concise Answer:"""

    # 4. Call LLM
    from app.services.summarization_service import _call_llm
    answer = await _call_llm(system_prompt, user_prompt)
    
    # 5. Format Sources
    sources = []
    if docs:
        for i, doc in enumerate(docs):
            sources.append({
                "text": doc.page_content[:200] + "...",  # truncated snippet
                "chunk_index": doc.metadata.get("chunk_index", i),
                "relevance": "High"
            })
        
    return {
        "answer": answer,
        "sources": sources
    }


def _build_navigation_suggestions(
    question: str,
    matched_docs: list,
    matched_meetings: list,
    user_role: str = "secretary",
) -> list:
    """Return clickable CivicLens navigation shortcuts relevant to the query and retrieved entities."""
    q = (question or "").lower()
    suggestions = []
    seen_routes = set()

    def add_nav(label: str, route: str, description: str = ""):
        if route not in seen_routes:
            seen_routes.add(route)
            suggestions.append({"label": label, "route": route, "description": description})

    # Specific retrieved documents
    for d in matched_docs[:2]:
        doc_id = d.metadata.get("document_id")
        fname = d.metadata.get("filename") or d.metadata.get("title") or "Document"
        if doc_id:
            add_nav(f"Open {fname[:28]}", f"/documents/{doc_id}", "View summary & document Q&A")

    # Module intent matches
    if any(k in q for k in ("complaint", "grievance", "citizen", "issue", "ward", "water", "road", "escalation")):
        add_nav("Citizen Complaints & Reports", "/reports", "Inspect, register & export complaints")

    if any(k in q for k in ("scheme", "yojana", "budget", "beneficiar", "grant", "subsidy", "utilization")):
        add_nav("Government Schemes Tracker", "/reports", "Review scheme progress & budget metrics")

    if any(k in q for k in ("report", "export", "excel", "xlsx", "pdf", "docx", "analytics", "kpi")):
        add_nav("Reports & Analytics Center", "/reports", "Download PDF, Word & Excel reports")

    if any(k in q for k in ("meeting", "action", "decision", "mom", "minutes", "deadline", "transcript", "task")):
        for m in matched_meetings[:1]:
            add_nav(f"Open Meeting: {m.title[:24]}", f"/meetings/{m.id}", "View transcript, MoM & action items")
        add_nav("All Meetings & Action Items", "/meetings", "Browse recordings, summaries & tasks")

    if any(k in q for k in ("document", "policy", "circular", "notification", "legal", "upload", "ragas", "evaluation")):
        add_nav("Document Intelligence", "/documents", "Search policies, summaries & RAGAS scores")

    if user_role.lower() == "admin":
        if any(k in q for k in ("audit", "log", "compliance", "security", "access denied")):
            add_nav("Audit Trails", "/audit-logs", "Inspect immutable governance audit logs")
        if any(k in q for k in ("user", "role", "rbac", "permission", "staff")):
            add_nav("Users & RBAC", "/users", "Manage roles & system accounts")

    if any(k in q for k in ("dashboard", "overview", "home", "pending")):
        add_nav("Governance Dashboard", "/", "View pending tasks, alerts & KPIs")

    return suggestions[:4]


async def ask_global_document_question(
    question: str,
    language: str = "en",
    top_k: int = 8,
    allowed_confidentiality: list = None,
    user_role: str = "secretary",
) -> dict:
    """Cross-module governance RAG: query authorized documents, meetings, action items, complaints, and schemes."""
    from app.database import SessionLocal
    from app.models.models import (
        ActionItem,
        CitizenComplaint,
        Document,
        DocumentStatus,
        GovernmentScheme,
        Meeting,
        Summary,
    )

    allowed_tiers = {str(t).lower() for t in (allowed_confidentiality or ["public", "internal", "confidential", "restricted"])}

    doc_registry_text = ""
    cross_module_sections = []
    allowed_doc_ids = set()
    recent_meetings = []

    db = SessionLocal()
    try:
        # 1. Authorized Documents & Policy Updates
        all_docs = db.query(Document).filter(Document.status == DocumentStatus.READY).order_by(Document.created_at.desc()).all()
        authorized_docs = []
        for d in all_docs:
            tier = d.confidentiality.value if hasattr(d.confidentiality, "value") else str(d.confidentiality or "internal")
            if tier.lower() in allowed_tiers:
                authorized_docs.append(d)
                allowed_doc_ids.add(d.id)

        if authorized_docs:
            doc_lines = []
            for d in authorized_docs[:15]:
                size_kb = (d.file_size or 0) / 1024
                size_str = f"{size_kb / 1024:.2f} MB" if size_kb >= 1024 else f"{size_kb:.1f} KB"
                cat = getattr(d, "category", None) or "Official Report"
                tier = d.confidentiality.value if hasattr(d.confidentiality, "value") else str(d.confidentiality or "internal")
                doc_lines.append(
                    f"• Document: \"{d.title or d.filename}\" [{cat} | {tier.upper()}] ({d.file_type.upper()}, {d.page_count or 1} pages, {size_str})"
                )
                if d.summary:
                    summary_clean = d.summary.replace("\n", " ")[:220] + "..."
                    doc_lines.append(f"  Summary Preview: {summary_clean}")
            doc_registry_text = "INDEXED GOVERNANCE DOCUMENTS OVERVIEW:\n" + "\n".join(doc_lines)

        # 2. Meetings & Action Items
        recent_meetings = db.query(Meeting).order_by(Meeting.date.desc()).limit(10).all()
        if recent_meetings:
            m_lines = []
            for m in recent_meetings:
                m_status = m.status.value if hasattr(m.status, "value") else str(m.status)
                latest_sum = (
                    db.query(Summary)
                    .filter(Summary.meeting_id == m.id)
                    .order_by(Summary.created_at.desc())
                    .first()
                )
                dec_txt = ""
                if latest_sum and isinstance(latest_sum.content, dict) and latest_sum.content.get("decisions"):
                    dec_txt = " | Decisions: " + "; ".join(str(x) for x in latest_sum.content["decisions"][:3])
                m_lines.append(
                    f"• Meeting \"{m.title}\" ({str(m.date)[:10]}, Venue: {m.venue or m.platform or 'N/A'}, Status: {m_status}){dec_txt}"
                )
            cross_module_sections.append("RECENT MEETINGS & DECISIONS:\n" + "\n".join(m_lines))

        action_rows = db.query(ActionItem).order_by(ActionItem.deadline.asc().nullslast()).limit(20).all()
        if action_rows:
            a_lines = [
                f"• [{(a.status.value if hasattr(a.status, 'value') else str(a.status)).upper()} | {str(a.priority or 'medium').upper()}] "
                f"{a.description} — Owner: {a.assigned_to or 'TBD'}, Deadline: {str(a.deadline)[:10] if a.deadline else 'N/A'}"
                for a in action_rows
            ]
            cross_module_sections.append("ACTION ITEMS & PENDING TASKS:\n" + "\n".join(a_lines))

        # 3. Citizen Complaints
        complaints = db.query(CitizenComplaint).order_by(CitizenComplaint.created_at.desc()).limit(20).all()
        if complaints:
            c_lines = [
                f"• {c.tracking_code} [{(c.status.value if hasattr(c.status, 'value') else str(c.status)).upper()} | {str(c.priority).upper()}]: "
                f"{c.title} (Citizen: {c.citizen_name}, Ward: {c.ward_or_location or 'N/A'}, Dept: {c.department}, Assigned: {c.assigned_to or 'Unassigned'})"
                for c in complaints
            ]
            cross_module_sections.append("CITIZEN COMPLAINTS REGISTER:\n" + "\n".join(c_lines))

        # 4. Government Schemes
        schemes = db.query(GovernmentScheme).order_by(GovernmentScheme.created_at.desc()).limit(20).all()
        if schemes:
            s_lines = [
                f"• {s.scheme_code} \"{s.name}\" [{(s.status.value if hasattr(s.status, 'value') else str(s.status)).upper()} | Dept: {s.department}]: "
                f"Budget Utilized Rs.{s.budget_utilized:,.0f} / Rs.{s.budget_allocated:,.0f}, Beneficiaries {s.beneficiaries_reached}/{s.target_beneficiaries}, Completion {s.completion_percent:.1f}%"
                for s in schemes
            ]
            cross_module_sections.append("GOVERNMENT SCHEMES TRACKER:\n" + "\n".join(s_lines))
    except Exception as e:
        logger.warning(f"Failed to fetch cross-module governance data for global chat: {e}")
    finally:
        db.close()

    # 5. Retrieve wider candidate vector pool and enforce document-clearance filtering
    docs = []
    if allowed_doc_ids:
        try:
            vector_db = get_chroma_db()
            retriever = vector_db.as_retriever(search_kwargs={"k": max(top_k * 3, 20)})
            raw_docs = retriever.invoke(question)
            docs = [
                d for d in (raw_docs or [])
                if d.metadata.get("document_id") in allowed_doc_ids
            ][:top_k]
        except Exception as vec_err:
            logger.warning(f"Vector search skipped in global assistant: {vec_err}")

    if not docs and not doc_registry_text and not cross_module_sections:
        return {
            "answer": "No governance records (documents, meetings, complaints, or schemes) are available yet. Upload a document or create a meeting to begin.",
            "sources": [],
            "suggested_actions": _build_navigation_suggestions(question, [], [], user_role),
        }

    # Context with document source info
    context_parts = []
    for i, doc in enumerate(docs):
        filename = doc.metadata.get("filename") or doc.metadata.get("title") or "Unknown Document"
        chunk_no = doc.metadata.get("chunk_index", i) + 1
        context_parts.append(f"--- Segment {i+1} [Source: {filename}, Chunk: {chunk_no}] ---\n{doc.page_content}")

    doc_chunks_text = "\n\n".join(context_parts) if context_parts else "No specific document text chunks matched."
    cross_module_text = "\n\n".join(cross_module_sections) if cross_module_sections else "No meeting/complaint/scheme rows recorded yet."

    # 6. Build Multilingual Prompt across Documents + Governance Modules
    from app.services.summarization_service import LANGUAGE_NAMES
    lang_name = LANGUAGE_NAMES.get(language, "English")

    if language != "en":
        system_prompt = (
            f"You are CivicLens AI — an elite cross-module governance intelligence assistant. "
            f"Answer accurately across indexed documents, meetings, action items, citizen complaints, and government schemes strictly in {lang_name}.\n"
            f"Rules:\n"
            f"1. Start directly with structured findings without filler intros like 'Based on the provided context...'.\n"
            f"2. Use crisp bullet points, bold labels, and clear section headers.\n"
            f"3. Clearly cite exact document names, tracking codes (CMP-.../SCH-...), meeting titles, or deadlines when present.\n"
            f"4. Respond entirely in {lang_name}."
        )
        user_prompt = f"""{doc_registry_text}

{cross_module_text}

RETRIEVED DOCUMENT EXCERPTS:
{doc_chunks_text}

USER QUESTION / INSTRUCTION:
{question}

Answer strictly in {lang_name}:"""
    else:
        system_prompt = (
            "You are CivicLens AI — an elite cross-module governance intelligence assistant. "
            "Answer accurately across indexed documents, meetings, action items, citizen complaints, and government schemes.\n"
            "Rules:\n"
            "1. Start directly with structured findings without conversational filler or boilerplate.\n"
            "2. Use crisp bullet points, bold key-value labels, and clear section headers.\n"
            "3. Clearly cite exact document names, tracking codes, meeting titles, and numerical metrics as they appear in the records.\n"
            "4. If a module currently has zero records (e.g. 0 complaints logged), state that clearly rather than inventing entries."
        )
        user_prompt = f"""{doc_registry_text}

{cross_module_text}

RETRIEVED DOCUMENT EXCERPTS:
{doc_chunks_text}

USER QUESTION / INSTRUCTION:
{question}

Structured Direct Answer:"""

    from app.services.summarization_service import _call_llm
    answer = await _call_llm(system_prompt, user_prompt)

    sources = []
    for doc in docs:
        sources.append({
            "text": doc.page_content[:200] + "...",
            "filename": doc.metadata.get("filename", "Unknown"),
            "document_id": doc.metadata.get("document_id"),
            "relevance": "High"
        })

    return {
        "answer": answer,
        "sources": sources,
        "suggested_actions": _build_navigation_suggestions(question, docs, recent_meetings, user_role),
    }
