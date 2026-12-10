"""Document service: Upload, digital + OCR text extraction, classification, keywords, and DB persistence."""
import io
import json
import logging
import os
import re
from collections import Counter
from typing import List, Optional, Tuple
from fastapi import UploadFile
from sqlalchemy.orm import Session

from app.config import settings
from app.models.models import ConfidentialityLevel, Document, DocumentStatus

logger = logging.getLogger(__name__)

SRS_DOCUMENT_CATEGORIES = [
    "Government Policy",
    "Circular",
    "Official Report",
    "Notification",
    "Scheme Document",
    "Legal Document",
    "Research & Technical",
    "Academic & Coursework",
]

_ocr_engine = None


def _get_ocr_engine():
    """Lazily initialize RapidOCR engine once for scanned PDFs."""
    global _ocr_engine
    if _ocr_engine is None:
        from rapidocr_onnxruntime import RapidOCR
        _ocr_engine = RapidOCR()
    return _ocr_engine


def parse_confidentiality(level: Optional[str]) -> ConfidentialityLevel:
    """Normalize string into ConfidentialityLevel enum."""
    val = (level or "internal").strip().lower()
    mapping = {
        "public": ConfidentialityLevel.PUBLIC,
        "internal": ConfidentialityLevel.INTERNAL,
        "confidential": ConfidentialityLevel.CONFIDENTIAL,
        "restricted": ConfidentialityLevel.RESTRICTED,
    }
    return mapping.get(val, ConfidentialityLevel.INTERNAL)


def normalize_category(raw_category: Optional[str]) -> str:
    """Map free-text or partial label onto the canonical SRS document categories."""
    if not raw_category:
        return "Official Report"
    lower = raw_category.strip().lower()
    if lower in ("auto", "detect", "auto-detect"):
        return "auto"
    for cat in SRS_DOCUMENT_CATEGORIES:
        if cat.lower() == lower:
            return cat
    if "policy" in lower or "guideline" in lower:
        return "Government Policy"
    if "circular" in lower or "memo" in lower or "office order" in lower:
        return "Circular"
    if "notif" in lower or "gazette" in lower or "announcement" in lower:
        return "Notification"
    if "scheme" in lower or "yojana" in lower or "beneficiar" in lower or "eligib" in lower:
        return "Scheme Document"
    if "legal" in lower or "act" in lower or "statut" in lower or "court" in lower or "ordinance" in lower or "law" in lower:
        return "Legal Document"
    if "research" in lower or "technical" in lower or "paper" in lower or "experiment" in lower:
        return "Research & Technical"
    if "academic" in lower or "course" in lower or "syllabus" in lower or "student" in lower or "lecture" in lower:
        return "Academic & Coursework"
    return "Official Report"


def classify_by_document_words(text: str, title: str = "") -> Tuple[str, List[str], float]:
    """
    Classify a document strictly from its vocabulary & word frequencies (English + Devanagari).
    Returns: (category, keywords, confidence_margin)
    """
    title_l = (title or "").lower()
    # Combine head + tail so long multi-page documents reflect full content
    raw_text = text or ""
    if len(raw_text) > 25000:
        body_sample = raw_text[:18000] + "\n" + raw_text[-7000:]
    else:
        body_sample = raw_text
    body_l = body_sample.lower()

    # Weighted lexical rules: (strong_terms weight=3.5, supporting_terms weight=1.5)
    lexicon = {
        "Government Policy": (
            ["national policy", "state policy", "policy framework", "strategic framework", "policy guideline", "standard operating procedure", "governance reform", "शासन धोरण", "राष्ट्रीय नीति", "धोरण"],
            ["policy", "guideline", "guidelines", "framework", "roadmap", "vision", "mission", "directive", "initiative", "reforms", "नीति", "नियमावली"],
        ),
        "Circular": (
            ["circular", "office memorandum", "office order", "hereby instructed", "strict compliance", "all heads of department", "departmental circular", "परिपत्रक", "शासन निर्णय", "कार्यालयीन आदेश"],
            ["memo", "memorandum", "directed to", "compliance", "standing order", "instruction", "circulated", "undersigned", "आदेश", "ज्ञापन"],
        ),
        "Notification": (
            ["notification", "official gazette", "extraordinary gazette", "hereby notified", "public notice", "tender notice", "recruitment notice", "अधिसूचना", "जाहीरनामा", "राजपत्र"],
            ["gazette", "notified", "notice", "announcement", "inviting applications", "effective from", "press release", "corrigendum", "सूचना"],
        ),
        "Scheme Document": (
            ["scheme", "yojana", "beneficiary", "beneficiaries", "eligibility criteria", "pradhan mantri", "mukhyamantri", "grant-in-aid", "योजना", "लाभार्थी", "पात्रता"],
            ["subsidy", "grant", "welfare", "scholarship", "pension", "enrollment", "applicant", "disbursement", "target group", "pm-", "अनुदान"],
        ),
        "Legal Document": (
            ["writ petition", "high court", "supreme court", "ordinance", "affidavit", "statute", "sub-section", "penal code", "memorandum of understanding", "अधिनियम", "न्यायालय"],
            ["section", "clause", "act", "amendment", "tribunal", "jurisdiction", "regulation", "constitution", "plaintiff", "respondent", "contract", "agreement", "कायदा", "कलम"],
        ),
        "Research & Technical": (
            ["abstract", "methodology", "proposed system", "experimental results", "benchmark", "neural network", "transformer", "procedia", "naacl", "ieee", "architecture", "accuracy"],
            ["dataset", "algorithm", "pipeline", "embedding", "vector", "retrieval", "semantic", "training", "model", "classifier", "precision", "recall", "baseline", "evaluation", "latency"],
        ),
        "Academic & Coursework": (
            ["course material", "mini-project", "mini project", "b.tech", "semester", "syllabus", "curriculum", "assignment", "sanijivani", "sanjivani", "college of engineering", "guidance of dr."],
            ["course", "unit ii", "unit i", "faculty", "student", "students", "academic", "exam", "lecture", "definition", "tutorial", "homework", "plagiarism", "degree"],
        ),
        "Official Report": (
            ["comptroller and auditor general", "audit report", "appropriation accounts", "state finances", "fiscal responsibility", "frbm", "cag", "महालेखापरीक्षक", "लेखापरीक्षण", "अहवाल", "राजकोषीय", "विनियोजन"],
            ["audit", "expenditure", "fiscal", "revenue", "deficit", "savings", "excess", "treasury", "utilisation certificate", "annual report", "findings", "survey", "खर्च", "महसूल"],
        ),
    }

    def _count_term(haystack: str, term: str) -> int:
        # Word-boundary matching avoids substring false hits like 'act' inside 'impact'
        if any(ord(c) > 255 for c in term):
            return haystack.count(term)
        pattern = r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])"
        return len(re.findall(pattern, haystack))

    scores = {}
    for cat, (strong_terms, support_terms) in lexicon.items():
        score = 0.0
        for term in strong_terms:
            score += _count_term(title_l, term) * 6.0
            score += min(_count_term(body_l, term), 12) * 3.5
        for term in support_terms:
            score += _count_term(title_l, term) * 3.0
            score += min(_count_term(body_l, term), 12) * 1.5
        scores[cat] = score

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    best_cat, best_score = ranked[0]
    second_score = ranked[1][1] if len(ranked) > 1 else 0.0
    if best_score <= 0:
        best_cat = "Official Report"
    confidence_margin = round(best_score - second_score, 2)

    stopwords = {
        "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "have",
        "has", "had", "not", "but", "which", "will", "been", "shall", "such", "their", "also",
        "into", "than", "other", "more", "under", "about", "there", "these", "those", "page",
        "document", "government", "state", "department", "section", "year", "total", "report",
        "used", "using", "based", "system", "data", "between", "each", "only", "when", "where",
        "आहे", "आणि", "या", "मध्ये", "साठी", "किंवा", "येथे", "द्वारे", "करण्यात", "असून",
    }
    words = re.findall(r"[a-zA-Z\u0900-\u097f][a-zA-Z\u0900-\u097f\-]{2,24}", f"{title} {body_sample}")
    freq = Counter(w.lower() for w in words if w.lower() not in stopwords and not w.isdigit())
    keywords = [w if any(ord(c) > 255 for c in w) else w.title() for w, _ in freq.most_common(7)]
    return best_cat, keywords, confidence_margin


def _heuristic_classify_and_keywords(text: str, title: str = "") -> Tuple[str, List[str]]:
    cat, kws, _ = classify_by_document_words(text, title)
    return cat, kws


async def classify_and_extract_keywords(
    text: str,
    title: str = "",
    requested_category: Optional[str] = None,
) -> Tuple[str, List[str]]:
    """Classify document automatically from its words & extract governance/topic keywords."""
    word_cat, word_keywords, margin = classify_by_document_words(text, title)
    final_category = word_cat

    sample = (text or "")[:3500]
    try:
        from app.services.summarization_service import _call_llm

        cats_list = ", ".join(f"'{c}'" for c in SRS_DOCUMENT_CATEGORIES)
        system_prompt = (
            "You are an automated document taxonomy classifier and keyword extractor. "
            f"Classify the document strictly by its vocabulary and content into EXACTLY ONE category from: [{cats_list}] "
            "and extract 5 to 7 concise topic keywords. "
            "Respond ONLY in valid JSON: {\"category\": \"...\", \"keywords\": [\"...\"]}."
        )
        user_prompt = f"Title: {title}\nDetected Lexical Category Signal: {word_cat} (margin={margin})\n\nExcerpt:\n{sample}"
        raw = await _call_llm(system_prompt, user_prompt)

        clean = raw.strip()
        if clean.startswith("```json"):
            clean = clean[7:]
        elif clean.startswith("```"):
            clean = clean[3:]
        if clean.endswith("```"):
            clean = clean[:-3]
        parsed = json.loads(clean.strip())

        # Strong lexical margin trusts word-frequency classification directly; otherwise refine with LLM
        if margin < 8.0 and parsed.get("category"):
            detected = normalize_category(parsed["category"])
            if detected != "auto":
                final_category = detected

        kws = parsed.get("keywords")
        if isinstance(kws, list) and len(kws) > 0:
            cleaned_kws = [str(k).strip() for k in kws if str(k).strip()][:7]
            if cleaned_kws:
                return final_category, cleaned_kws
    except Exception as exc:
        logger.warning(f"LLM classification/keyword extraction fallback used: {exc}")

    return final_category, word_keywords


def _extract_ocr_text_for_pages(pdf_bytes: bytes, page_indices: List[int]) -> dict[int, str]:
    """Run local RapidOCR via PyMuPDF page rasterization for scanned/image-based PDF pages."""
    ocr_texts: dict[int, str] = {}
    if not page_indices:
        return ocr_texts

    try:
        import pymupdf
        engine = _get_ocr_engine()
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        # Cap OCR at 25 pages per upload so large scanned archives stay responsive
        for idx in page_indices[:25]:
            if idx >= len(doc):
                continue
            page = doc[idx]
            pix = page.get_pixmap(dpi=150)
            img_bytes = pix.tobytes("png")
            result, _ = engine(img_bytes)
            if result:
                lines = [item[1] for item in result if len(item) >= 2 and item[1]]
                text = "\n".join(lines).strip()
                if text:
                    ocr_texts[idx] = text
        doc.close()
    except Exception as exc:
        logger.warning(f"Scanned PDF OCR fallback encountered an issue: {exc}")

    return ocr_texts


async def save_and_extract_document(
    db: Session,
    upload_file: UploadFile,
    uploaded_by: Optional[str] = None,
    title: Optional[str] = None,
    language: str = "en",
    category: Optional[str] = "auto",
    confidentiality: Optional[str] = "internal",
) -> Tuple[Document, str]:
    """Save an uploaded document to disk, extract digital + OCR text, and store metadata in DB."""
    initial_cat = normalize_category(category)
    if initial_cat == "auto":
        initial_cat = "Official Report"

    conf_enum = parse_confidentiality(confidentiality)

    # 1. Create initial DB entry
    db_doc = Document(
        filename=upload_file.filename,
        title=title or upload_file.filename,
        file_path="",
        file_type="unknown",
        category=initial_cat,
        keywords=[],
        confidentiality=conf_enum,
        ocr_applied=False,
        status=DocumentStatus.UPLOADED,
        language=language,
        uploaded_by=uploaded_by,
    )
    db.add(db_doc)
    db.commit()
    db.refresh(db_doc)

    ext = os.path.splitext(upload_file.filename)[1].lower()
    file_type = "pdf" if ext == ".pdf" else "docx" if ext == ".docx" else "txt" if ext == ".txt" else "unknown"

    # 2. Save file on disk
    os.makedirs(settings.upload_dir, exist_ok=True)
    file_path = os.path.join(settings.upload_dir, f"{db_doc.id}{ext}")
    content = await upload_file.read()
    file_size = len(content)

    with open(file_path, "wb") as f:
        f.write(content)

    db_doc.file_path = file_path
    db_doc.file_type = file_type
    db_doc.file_size = file_size
    db_doc.status = DocumentStatus.PROCESSING
    db.commit()

    try:
        # 3. Extract text (with OCR fallback for scanned PDF pages)
        extracted_pages: List[str] = []
        page_count = 1
        ocr_applied = False

        if file_type == "pdf":
            import pypdf

            pdf_reader = pypdf.PdfReader(io.BytesIO(content))
            page_count = len(pdf_reader.pages)
            per_page_text: dict[int, str] = {}
            pages_needing_ocr: List[int] = []

            for i, page in enumerate(pdf_reader.pages):
                text = (page.extract_text() or "").strip()
                if len(text) >= 30:
                    per_page_text[i] = text
                else:
                    pages_needing_ocr.append(i)
                    if text:
                        per_page_text[i] = text

            if pages_needing_ocr:
                logger.info(
                    f"Document {db_doc.id}: Running OCR on {len(pages_needing_ocr)} scanned/low-text PDF page(s)..."
                )
                ocr_results = _extract_ocr_text_for_pages(content, pages_needing_ocr)
                if ocr_results:
                    ocr_applied = True
                    for idx, ocr_text in ocr_results.items():
                        existing = per_page_text.get(idx, "")
                        per_page_text[idx] = f"{existing}\n{ocr_text}".strip() if existing else ocr_text

            for i in range(page_count):
                if i in per_page_text and per_page_text[i].strip():
                    extracted_pages.append(f"\n--- Page {i + 1} of {page_count} ---\n{per_page_text[i]}\n")

            extracted_text = "\n".join(extracted_pages)
        elif file_type == "txt":
            extracted_text = content.decode("utf-8", errors="ignore")
            page_count = max(1, len(extracted_text.splitlines()) // 40)
        elif file_type == "docx":
            import docx

            doc = docx.Document(io.BytesIO(content))
            extracted_text = "\n".join([p.text for p in doc.paragraphs if p.text.strip()])
            page_count = max(1, len(doc.paragraphs) // 10)
        else:
            raise ValueError(f"Unsupported file type: {ext}")

        # Classify immediately from extracted document words before background AI task
        if extracted_text and extracted_text.strip():
            word_cat, word_kws, _ = classify_by_document_words(extracted_text, db_doc.title or db_doc.filename)
            db_doc.category = word_cat
            db_doc.keywords = word_kws

        db_doc.page_count = page_count
        db_doc.ocr_applied = ocr_applied
        db.commit()
        db.refresh(db_doc)

        return db_doc, extracted_text

    except Exception as e:
        logger.error(f"Error processing document {db_doc.id}: {e}")
        db_doc.status = DocumentStatus.FAILED
        db_doc.summary = f"Error extracting text: {str(e)}"
        db.commit()
        raise e
