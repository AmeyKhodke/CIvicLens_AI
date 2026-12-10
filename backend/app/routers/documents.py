"""Router for Document Upload, Classification, Keyword Extraction, OCR, Confidentiality RBAC, and RAG."""
import logging
import os
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile
from sqlalchemy.orm import Session

from app.database import get_db
from app.middleware.audit import get_client_ip, log_action
from app.middleware.auth import (
    ensure_document_clearance,
    get_allowed_confidentiality_levels,
    get_current_user,
    require_government_staff,
)
from app.models.models import Document, DocumentStatus, RAGEvaluation, User
from app.schemas import (
    DocumentChatRequest,
    DocumentChatResponse,
    DocumentOut,
    DocumentUpdate,
    RAGEvaluationRequest,
    RAGEvaluationResponse,
)
from app.services.document_service import (
    classify_and_extract_keywords,
    normalize_category,
    parse_confidentiality,
    save_and_extract_document,
)
from app.services.rag_service import (
    ask_document_question,
    ask_global_document_question,
    delete_document_vectors,
    get_chroma_db,
    index_document,
)
from app.services.summarization_service import LANGUAGE_NAMES, _call_llm
from app.services.report_service import (
    strip_markdown,
    stream_excel_workbook,
    stream_structured_docx,
    stream_structured_pdf,
    utc_stamp,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/documents", tags=["Documents"], dependencies=[Depends(require_government_staff)])


def _ensure_clearance_audited(
    db: Session,
    current_user: User,
    doc: Document,
    endpoint: str,
    ip_address: Optional[str] = None,
) -> None:
    """Enforce document confidentiality clearance and log ACCESS_DENIED on violation."""
    try:
        ensure_document_clearance(current_user, doc)
    except HTTPException as exc:
        conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            doc.id,
            {
                "endpoint": endpoint,
                "filename": doc.filename,
                "confidentiality": conf_val,
                "reason": exc.detail,
            },
            ip_address=ip_address,
        )
        raise


async def process_document_background(
    document_id: str,
    extracted_text: str,
    requested_category: Optional[str] = "auto",
):
    """Background task to classify, extract keywords, summarize, and vectorize a document."""
    from app.database import SessionLocal

    bg_db = SessionLocal()
    try:
        doc = bg_db.query(Document).filter(Document.id == document_id).first()
        if not doc:
            logger.error(f"Background task: document {document_id} not found")
            return

        # 1. Mark as PROCESSING
        doc.status = DocumentStatus.PROCESSING
        bg_db.commit()
        logger.info(f"Document {document_id} ({doc.filename}): Starting processing...")

        # 2. Classify category & extract keywords
        category, keywords = await classify_and_extract_keywords(
            text=extracted_text,
            title=doc.title or doc.filename,
            requested_category=requested_category,
        )
        doc.category = category
        doc.keywords = keywords
        bg_db.commit()
        logger.info(f"Document {document_id}: Classified as '{category}' with {len(keywords)} keywords")

        # 3. Generate Summary in the requested language
        doc_lang = doc.language or "en"
        lang_name = LANGUAGE_NAMES.get(doc_lang, "English")
        logger.info(f"Document {document_id}: Generating AI summary in {lang_name}...")

        if len(extracted_text) > 8000:
            doc_sample = extracted_text[:5000] + "\n\n[... content truncated for summary ...]\n\n" + extracted_text[-3000:]
        else:
            doc_sample = extracted_text

        if doc_lang != "en":
            system_prompt = f"You are an elite government executive analyst. Produce a concise, high-impact executive summary strictly in {lang_name}. Total length MUST be between 250 to 350 words maximum. Be direct, formal, and highlight critical figures, key findings, and decisions. Do not write excessive prose."
            user_prompt = f"""Generate a crisp, comprehensive EXECUTIVE SUMMARY of this governance document strictly in {lang_name} (max 300-350 words).
                            Format exactly with these 4 clear sections in {lang_name}:
                            ## 📌 Overview (विहंगावलोकन / सारांश)
                            (2-3 concise sentences on document context, authority, and period)

                            ## 🔍 Key Points & Findings (मुख्य निरीक्षणे व महत्त्वाचे मुद्दे)
                            (3-4 detailed bullet points of the most critical findings, policy objectives, and key numbers)

                            ## 💰 Financial Highlights (आर्थिक ठळक मुद्दे)
                            (2-3 bullet points on budget, expenditure, funding, or resource allocations, if applicable)

                            ## ⚡ Key Actions, Decisions & Conclusion (निर्णय, पुढील कृती व निष्कर्ष)
                            (2-3 concrete directives, required compliance actions, resolutions, and executive conclusion)

                            DOCUMENT CONTENT:
                            {doc_sample}"""
        else:
            system_prompt = "You are an elite government executive analyst. Produce a concise, high-impact executive summary. Total length MUST be between 250 to 350 words maximum. Be direct, formal, and highlight critical figures, key points, decisions, and conclusions. Do not write excessive prose."
            user_prompt = f"""Generate a crisp, comprehensive EXECUTIVE SUMMARY of this governance document (max 300-350 words).

            Format exactly with these 4 clear sections:
            ## 📌 Overview
            (2-3 concise sentences on document context, issuing authority, and period)

            ## 🔍 Key Points & Findings
            (3-4 detailed bullet points of the most critical findings, core takeaways, and specific figures)

            ## 💰 Financial Highlights
            (2-3 bullet points on budget, expenditure, revenue, funding, or resource metrics)

            ## ⚡ Key Actions, Decisions & Conclusion
            (2-3 concrete directives, required compliance actions, mandates, and executive conclusion)

            DOCUMENT CONTENT:
            {doc_sample}"""

        summary = await _call_llm(system_prompt, user_prompt)

        doc.summary = summary
        bg_db.commit()
        logger.info(f"Document {document_id}: Summary generated in {lang_name} ({len(summary)} chars)")

        # 4. Vectorize for RAG with category & confidentiality metadata
        logger.info(f"Document {document_id}: Indexing for RAG...")
        conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
        meta = {
            "filename": doc.filename,
            "file_type": doc.file_type,
            "title": doc.title or doc.filename,
            "category": doc.category or "Official Report",
            "confidentiality": conf_val,
        }
        num_chunks = await index_document(document_id, extracted_text, doc_metadata=meta)
        logger.info(f"Document {document_id}: Indexed {num_chunks} chunks")

        # 5. Mark as READY
        doc.status = DocumentStatus.READY
        bg_db.commit()
        logger.info(f"Document {document_id}: Processing complete ✅")

    except Exception as e:
        logger.exception(f"Document {document_id}: Background processing failed: {e}")
        try:
            doc = bg_db.query(Document).filter(Document.id == document_id).first()
            if doc:
                doc.status = DocumentStatus.FAILED
                doc.summary = f"Processing failed: {str(e)}"
                bg_db.commit()
        except Exception as inner:
            logger.error(f"Could not update failure status: {inner}")
    finally:
        bg_db.close()


# ── IMPORTANT: literal routes must come BEFORE parameterized routes ──

@router.post("/upload", response_model=DocumentOut)
async def upload_document(
    background_tasks: BackgroundTasks,
    http_request: Request,
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    language: str = Form("en"),
    category: Optional[str] = Form("auto"),
    confidentiality: str = Form("internal"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Upload a document (PDF, DOCX, TXT) with OCR fallback, AI classification, and confidentiality tier."""
    client_ip = get_client_ip(http_request)
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            None,
            {"endpoint": "upload", "filename": file.filename, "reason": "Read-only role attempted upload"},
            ip_address=client_ip,
        )
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access and cannot upload documents.")

    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in [".pdf", ".docx", ".txt"]:
        raise HTTPException(status_code=400, detail="Only PDF, DOCX, and TXT files are supported")

    conf_enum = parse_confidentiality(confidentiality)
    allowed = get_allowed_confidentiality_levels(current_user.role)
    if conf_enum.value not in allowed:
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            None,
            {
                "endpoint": "upload",
                "filename": file.filename,
                "attempted_confidentiality": conf_enum.value,
                "reason": f"Role '{role_val}' lacks '{conf_enum.value}' clearance",
            },
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=403,
            detail=f"Role '{role_val}' is not authorized to upload '{conf_enum.value}' confidentiality documents.",
        )

    db_doc, extracted_text = await save_and_extract_document(
        db=db,
        upload_file=file,
        uploaded_by=current_user.id,
        title=title,
        language=language,
        category=category,
        confidentiality=conf_enum.value,
    )

    log_action(
        db,
        current_user.id,
        "UPLOAD",
        "document",
        db_doc.id,
        {
            "filename": file.filename,
            "title": db_doc.title,
            "category": category or "auto",
            "confidentiality": conf_enum.value,
            "file_size": db_doc.file_size,
            "language": language,
            "ocr_applied": db_doc.ocr_applied,
        },
        ip_address=client_ip,
    )

    if extracted_text and extracted_text.strip():
        background_tasks.add_task(process_document_background, db_doc.id, extracted_text, "auto")
    else:
        db_doc.status = DocumentStatus.FAILED
        db_doc.summary = "No text could be extracted from the document (even after OCR attempt)."
        db.commit()

    return db_doc


@router.get("/", response_model=List[DocumentOut])
async def list_documents(
    http_request: Request,
    search: Optional[str] = None,
    category: Optional[str] = None,
    confidentiality: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List authorized documents filtered by user's role clearance, search query, category, and confidentiality."""
    allowed_tiers = set(get_allowed_confidentiality_levels(current_user.role))
    all_docs = db.query(Document).order_by(Document.created_at.desc()).all()

    filtered: List[Document] = []
    search_q = (search or "").strip().lower()
    cat_q = (category or "").strip()
    conf_q = (confidentiality or "").strip().lower()

    for doc in all_docs:
        doc_conf = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
        doc_conf_lower = doc_conf.lower()

        # Confidentiality RBAC filter
        if doc_conf_lower not in allowed_tiers:
            continue

        # Explicit confidentiality UI filter
        if conf_q and conf_q != "all" and doc_conf_lower != conf_q:
            continue

        # Category UI filter
        doc_cat = (doc.category or "Official Report").strip()
        if cat_q and cat_q.lower() != "all" and doc_cat.lower() != cat_q.lower():
            continue

        # Search query across title, filename, summary, category, and keywords
        if search_q:
            keywords_str = " ".join(str(k) for k in (doc.keywords or []))
            haystack = " ".join([
                doc.title or "",
                doc.filename or "",
                doc_cat,
                keywords_str,
                doc.summary or "",
            ]).lower()
            if search_q not in haystack:
                continue

        filtered.append(doc)

    if search_q:
        log_action(
            db,
            current_user.id,
            "SEARCH",
            "document",
            None,
            {
                "search": search_q[:120],
                "category": cat_q or "all",
                "confidentiality": conf_q or "all",
                "results_count": len(filtered),
            },
            ip_address=get_client_ip(http_request),
            dedup_seconds=3,
        )

    return filtered


@router.post("/assistant/chat", response_model=DocumentChatResponse)
async def global_assistant_chat(
    request: DocumentChatRequest,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ask questions across ALL authorized documents (RBAC-filtered global RAG assistant)."""
    try:
        role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
        allowed_tiers = get_allowed_confidentiality_levels(current_user.role)
        answer_data = await ask_global_document_question(
            question=request.question,
            language=request.language,
            allowed_confidentiality=allowed_tiers,
            user_role=role_val,
        )
        log_action(
            db,
            current_user.id,
            "GLOBAL_CHAT",
            "document",
            None,
            {
                "question": request.question[:120],
                "language": request.language,
                "sources_count": len(answer_data.get("sources", [])),
                "allowed_tiers": allowed_tiers,
            },
            ip_address=get_client_ip(http_request),
        )
        return answer_data
    except Exception as e:
        logger.exception(f"Global assistant chat failed: {e}")
        raise HTTPException(status_code=500, detail=f"Assistant error: {str(e)}")


@router.post("/auto-classify-all", response_model=List[DocumentOut])
async def auto_classify_all_documents(
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Automatically classify all authorized documents strictly from their text words & keywords."""
    client_ip = get_client_ip(http_request)
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    allowed_tiers = set(get_allowed_confidentiality_levels(current_user.role))
    docs = db.query(Document).order_by(Document.created_at.desc()).all()
    updated_docs: List[Document] = []
    vector_db = None
    try:
        vector_db = get_chroma_db()
    except Exception:
        pass

    for doc in docs:
        doc_conf = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
        if doc_conf.lower() not in allowed_tiers:
            continue

        sample_text = (doc.summary or "") + "\n"
        if vector_db is not None:
            try:
                chunks = vector_db.as_retriever(search_kwargs={"k": 6, "filter": {"document_id": doc.id}}).invoke(
                    doc.title or doc.filename
                )
                sample_text += "\n".join(c.page_content for c in chunks)
            except Exception:
                pass

        cat, kws = await classify_and_extract_keywords(
            text=sample_text or (doc.title or doc.filename),
            title=doc.title or doc.filename,
            requested_category="auto",
        )
        doc.category = cat
        doc.keywords = kws
        updated_docs.append(doc)

    db.commit()
    for d in updated_docs:
        db.refresh(d)

    log_action(
        db,
        current_user.id,
        "AUTO_RECLASSIFY_ALL",
        "document",
        None,
        {"reclassified_count": len(updated_docs)},
        ip_address=client_ip,
    )
    return updated_docs


# ── Parameterized routes below ──

@router.get("/{document_id}", response_model=DocumentOut)
async def get_document(
    document_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get metadata and summary of an authorized document."""
    client_ip = get_client_ip(http_request)
    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "get_document", client_ip)
    conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
    status_val = doc.status.value if hasattr(doc.status, "value") else str(doc.status or "")
    log_action(
        db,
        current_user.id,
        "READ",
        "document",
        document_id,
        {
            "filename": doc.filename,
            "title": doc.title,
            "confidentiality": conf_val,
            "status": status_val,
        },
        ip_address=client_ip,
        dedup_seconds=15,
    )
    return doc


@router.put("/{document_id}", response_model=DocumentOut)
async def update_document_metadata(
    document_id: str,
    update: DocumentUpdate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update document title, category, confidentiality tier, or keywords."""
    client_ip = get_client_ip(http_request)
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            document_id,
            {"endpoint": "update_document", "reason": "Read-only role attempted update"},
            ip_address=client_ip,
        )
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "update_document", client_ip)

    if update.title is not None and update.title.strip():
        doc.title = update.title.strip()
    if update.category is not None and update.category.strip():
        norm_cat = normalize_category(update.category)
        if norm_cat != "auto":
            doc.category = norm_cat
    if update.confidentiality is not None:
        new_conf = parse_confidentiality(update.confidentiality)
        if new_conf.value not in get_allowed_confidentiality_levels(current_user.role):
            log_action(
                db,
                current_user.id,
                "ACCESS_DENIED",
                "document",
                document_id,
                {"endpoint": "update_document", "attempted_confidentiality": new_conf.value},
                ip_address=client_ip,
            )
            raise HTTPException(
                status_code=403,
                detail=f"Role '{role_val}' cannot assign '{new_conf.value}' confidentiality.",
            )
        doc.confidentiality = new_conf
    if update.keywords is not None:
        doc.keywords = [str(k).strip() for k in update.keywords if str(k).strip()][:10]

    db.commit()
    db.refresh(doc)
    conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
    log_action(
        db,
        current_user.id,
        "UPDATE",
        "document",
        document_id,
        {"filename": doc.filename, "title": doc.title, "category": doc.category, "confidentiality": conf_val},
        ip_address=client_ip,
    )
    return doc


@router.post("/{document_id}/reclassify", response_model=DocumentOut)
async def reclassify_document(
    document_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Auto-classify category and extract keywords for an existing document."""
    client_ip = get_client_ip(http_request)
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            document_id,
            {"endpoint": "reclassify_document", "reason": "Read-only role attempted reclassify"},
            ip_address=client_ip,
        )
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "reclassify_document", client_ip)

    sample_text = (doc.summary or "") + "\n"
    try:
        vector_db = get_chroma_db()
        chunks = vector_db.as_retriever(search_kwargs={"k": 4, "filter": {"document_id": document_id}}).invoke(
            doc.title or doc.filename
        )
        sample_text += "\n".join(c.page_content for c in chunks)
    except Exception:
        pass

    category, keywords = await classify_and_extract_keywords(
        text=sample_text or (doc.title or doc.filename),
        title=doc.title or doc.filename,
        requested_category="auto",
    )
    doc.category = category
    doc.keywords = keywords
    db.commit()
    db.refresh(doc)
    log_action(
        db,
        current_user.id,
        "RECLASSIFY",
        "document",
        document_id,
        {"filename": doc.filename, "category": category, "keywords_count": len(keywords or [])},
        ip_address=client_ip,
    )
    return doc


@router.post("/{document_id}/chat", response_model=DocumentChatResponse)
async def chat_with_document(
    document_id: str,
    request: DocumentChatRequest,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Ask questions about a specific authorized document using RAG."""
    client_ip = get_client_ip(http_request)
    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "chat_with_document", client_ip)

    if doc.status.value != "ready":
        raise HTTPException(
            status_code=400,
            detail=f"Document is not ready for Q&A. Current status: {doc.status.value}",
        )

    try:
        answer_data = await ask_document_question(
            document_id=document_id,
            question=request.question,
            language=request.language,
            doc_obj=doc,
        )
        log_action(
            db,
            current_user.id,
            "CHAT",
            "document",
            document_id,
            {
                "filename": doc.filename,
                "title": doc.title,
                "question": request.question[:120],
                "language": request.language,
                "sources_count": len(answer_data.get("sources", [])),
            },
            ip_address=client_ip,
        )
        return answer_data
    except Exception as e:
        logger.exception(f"Document chat failed for {document_id}: {e}")
        raise HTTPException(status_code=500, detail=f"Chat error: {str(e)}")


@router.delete("/{document_id}")
async def delete_document(
    document_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a document, its physical file, and its ChromaDB vector embeddings."""
    client_ip = get_client_ip(http_request)
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            document_id,
            {"endpoint": "delete_document", "reason": "Read-only role attempted delete"},
            ip_address=client_ip,
        )
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "delete_document", client_ip)

    # 1. Delete physical file from disk if present
    if doc.file_path and os.path.exists(doc.file_path):
        try:
            os.remove(doc.file_path)
            logger.info(f"Deleted physical file {doc.file_path}")
        except Exception as e:
            logger.warning(f"Failed to delete physical file {doc.file_path}: {e}")

    # 2. Delete ChromaDB vector embeddings
    await delete_document_vectors(document_id)

    # 3. Delete associated evaluation records from DB
    db.query(RAGEvaluation).filter(RAGEvaluation.document_id == document_id).delete(synchronize_session=False)

    # 4. Delete document from DB
    filename = doc.filename
    title = doc.title
    conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
    db.delete(doc)
    db.commit()
    log_action(
        db,
        current_user.id,
        "DELETE",
        "document",
        document_id,
        {"filename": filename, "title": title, "confidentiality": conf_val},
        ip_address=client_ip,
    )
    logger.info(f"Deleted document record {document_id} ({filename})")

    return {"message": "Document deleted successfully", "id": document_id}


# ── RAGAS Evaluation Endpoints ──

@router.post("/{document_id}/evaluate", response_model=RAGEvaluationResponse)
async def evaluate_document_rag(
    document_id: str,
    http_request: Request,
    request: Optional[RAGEvaluationRequest] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Run RAGAS evaluation on an authorized document's retrieval & generation pipeline."""
    from app.services.evaluation_service import run_ragas_evaluation

    client_ip = get_client_ip(http_request)
    if current_user.role and current_user.role.value == "leader":
        log_action(
            db,
            current_user.id,
            "ACCESS_DENIED",
            "document",
            document_id,
            {"endpoint": "evaluate_document", "reason": "Read-only role attempted RAGAS evaluation"},
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=403,
            detail="Public Leader role has read-only access. Only officers or administrators can trigger evaluations.",
        )

    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "evaluate_document", client_ip)

    if doc.status.value != "ready":
        raise HTTPException(
            status_code=400,
            detail=f"Document is not ready for evaluation. Current status: {doc.status.value}",
        )

    custom_q = [q.model_dump() for q in request.custom_questions] if request and request.custom_questions else None
    top_k = request.top_k if request and request.top_k else 4

    try:
        eval_result = await run_ragas_evaluation(
            document_id=document_id,
            db=db,
            user_id=current_user.id,
            custom_questions=custom_q,
            top_k=top_k,
        )
        log_action(
            db,
            current_user.id,
            "EVALUATE",
            "document",
            document_id,
            {
                "filename": doc.filename,
                "overall_score": eval_result.get("overall_score") if isinstance(eval_result, dict) else getattr(eval_result, "overall_score", None),
                "total_questions": eval_result.get("total_questions") if isinstance(eval_result, dict) else getattr(eval_result, "total_questions", None),
                "top_k": top_k,
            },
            ip_address=client_ip,
        )
        return eval_result
    except Exception as e:
        logger.exception(f"RAGAS evaluation failed for {document_id}: {e}")
        raise HTTPException(status_code=500, detail=f"Evaluation execution error: {str(e)}")


@router.get("/{document_id}/evaluation", response_model=Optional[RAGEvaluationResponse])
async def get_document_rag_evaluation(
    document_id: str,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Fetch the latest cached RAGAS evaluation results for an authorized document."""
    from app.services.evaluation_service import get_latest_evaluation

    client_ip = get_client_ip(http_request)
    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "get_document_evaluation", client_ip)

    return get_latest_evaluation(document_id, db)


@router.get("/{document_id}/export")
async def export_document_report(
    document_id: str,
    http_request: Request,
    format: str = "pdf",
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export an authorized document's executive summary, metadata, keywords, and RAGAS scores (PDF/DOCX/XLSX/JSON)."""
    from app.services.evaluation_service import get_latest_evaluation

    client_ip = get_client_ip(http_request)
    doc = db.query(Document).filter(Document.id == document_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    _ensure_clearance_audited(db, current_user, doc, "export_document", client_ip)

    fmt = (format or "pdf").strip().lower()
    if fmt not in ("pdf", "docx", "xlsx", "json"):
        raise HTTPException(status_code=400, detail="Unsupported format. Use pdf, docx, xlsx, or json.")

    conf_val = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality or "internal")
    status_val = doc.status.value if hasattr(doc.status, "value") else str(doc.status or "")
    eval_data = get_latest_evaluation(document_id, db)
    doc_title = doc.title or doc.filename
    keywords = doc.keywords or []
    summary_clean = strip_markdown(doc.summary) or "No executive summary generated yet."

    log_action(
        db,
        current_user.id,
        "EXPORT",
        "document",
        document_id,
        {"filename": doc.filename, "format": fmt},
        ip_address=client_ip,
    )

    if fmt == "json":
        return {
            "exported_at": utc_stamp(),
            "document": {
                "id": doc.id,
                "title": doc_title,
                "filename": doc.filename,
                "file_type": doc.file_type,
                "category": doc.category or "Official Report",
                "confidentiality": conf_val,
                "status": status_val,
                "language": doc.language,
                "page_count": doc.page_count,
                "ocr_applied": bool(doc.ocr_applied),
                "keywords": keywords,
                "summary": doc.summary or "",
                "created_at": str(doc.created_at),
            },
            "rag_evaluation": eval_data,
        }

    kv_rows = [
        ("Document Title", doc_title),
        ("Filename", doc.filename),
        ("Category", doc.category or "Official Report"),
        ("Confidentiality Tier", conf_val.upper()),
        ("Pages / Language", f"{doc.page_count or 1} pages | {str(doc.language or 'en').upper()}"),
        ("OCR Applied", "Yes (Scanned PDF OCR)" if doc.ocr_applied else "No (Native Digital Text)"),
        ("Keywords", ", ".join(str(k) for k in keywords) if keywords else "None"),
    ]
    sections = [
        {
            "heading": "Executive Summary",
            "markdown": doc.summary or "No executive summary generated yet.",
        }
    ]
    if eval_data:
        metrics = eval_data.get("metrics", {})
        sections.append(
            {
                "heading": "RAG Quality Evaluation (RAGAS)",
                "headers": ["Metric", "Score", "Percentage"],
                "rows": [
                    ["Faithfulness", f"{metrics.get('faithfulness', 0):.2f}", f"{round(metrics.get('faithfulness', 0) * 100)}%"],
                    ["Answer Relevancy", f"{metrics.get('answer_relevancy', 0):.2f}", f"{round(metrics.get('answer_relevancy', 0) * 100)}%"],
                    ["Context Precision", f"{metrics.get('context_precision', 0):.2f}", f"{round(metrics.get('context_precision', 0) * 100)}%"],
                    ["Context Recall", f"{metrics.get('context_recall', 0):.2f}", f"{round(metrics.get('context_recall', 0) * 100)}%"],
                    ["Overall RAG Quality Score", f"{eval_data.get('overall_score', 0):.2f}", f"{round(eval_data.get('overall_score', 0) * 100)}%"],
                ],
            }
        )

    base_name = f"document_{doc.id[:8]}"
    if fmt == "pdf":
        return stream_structured_pdf(
            filename=f"{base_name}.pdf",
            title="CivicLens AI — Document Executive Brief",
            subtitle=f"Generated {utc_stamp()} | Classification: {conf_val.upper()}",
            kv_rows=kv_rows,
            sections=sections,
        )
    if fmt == "docx":
        return stream_structured_docx(
            filename=f"{base_name}.docx",
            title="CivicLens AI — Document Executive Brief",
            subtitle=f"Generated {utc_stamp()} | Classification: {conf_val.upper()}",
            kv_rows=kv_rows,
            sections=sections,
        )

    # Excel (.xlsx)
    meta_rows = [[k, v] for k, v in kv_rows] + [["Executive Summary", summary_clean]]
    sheets = [
        {
            "title": "Document Summary",
            "banner": f"CivicLens AI — {doc_title}",
            "subtitle": f"Category: {doc.category or 'Official Report'} | Clearance: {conf_val.upper()} | {utc_stamp()}",
            "headers": ["Field", "Value"],
            "rows": meta_rows,
        }
    ]
    if eval_data:
        metrics = eval_data.get("metrics", {})
        sheets.append(
            {
                "title": "RAGAS Evaluation",
                "banner": "RAG Pipeline Quality Assessment",
                "subtitle": f"Model: {eval_data.get('model_name', 'Groq')} | Questions: {eval_data.get('total_questions', 0)}",
                "headers": ["Metric", "Score (0-1)", "Percentage"],
                "rows": [
                    ["Faithfulness", metrics.get("faithfulness", 0), f"{round(metrics.get('faithfulness', 0) * 100)}%"],
                    ["Answer Relevancy", metrics.get("answer_relevancy", 0), f"{round(metrics.get('answer_relevancy', 0) * 100)}%"],
                    ["Context Precision", metrics.get("context_precision", 0), f"{round(metrics.get('context_precision', 0) * 100)}%"],
                    ["Context Recall", metrics.get("context_recall", 0), f"{round(metrics.get('context_recall', 0) * 100)}%"],
                    ["Overall RAG Quality Score", eval_data.get("overall_score", 0), f"{round(eval_data.get('overall_score', 0) * 100)}%"],
                ],
            }
        )
    return stream_excel_workbook(filename=f"{base_name}.xlsx", sheets=sheets)
