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
    return "Official Report"


def _heuristic_classify_and_keywords(text: str, title: str = "") -> Tuple[str, List[str]]:
    """Deterministic fallback for document classification and keyword identification."""
    combined = f"{title} {text[:6000]}".lower()

    category_signals = {
        "Government Policy": ["policy", "framework", "strategy", "national mission", "vision", "directive principles"],
        "Circular": ["circular", "office memorandum", "memo", "directed to", "strict compliance", "hereby instructed"],
        "Notification": ["notification", "gazette", "hereby notified", "public notice", "effective immediately", "applications invited"],
        "Scheme Document": ["scheme", "yojana", "beneficiary", "beneficiaries", "eligibility", "subsidy", "grant", "pm-"],
        "Legal Document": ["section", "act,", "act ", "clause", "statute", "constitution", "tribunal", "jurisdiction", "regulation"],
        "Official Report": ["report", "audit", "cag", "findings", "expenditure", "fiscal", "survey", "assessment"],
    }

    best_cat = "Official Report"
    best_hits = 0
    for cat, terms in category_signals.items():
        hits = sum(combined.count(t) for t in terms)
        if hits > best_hits:
            best_hits = hits
            best_cat = cat

    stopwords = {
        "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "have",
        "has", "had", "not", "but", "which", "will", "been", "shall", "such", "their", "also",
        "into", "than", "other", "more", "under", "about", "there", "these", "those", "page",
        "document", "government", "state", "department", "section", "year", "total", "report",
    }
    words = re.findall(r"\b[a-zA-Z][a-zA-Z\-]{3,22}\b", f"{title} {text[:8000]}")
    freq = Counter(w.lower() for w in words if w.lower() not in stopwords)
    keywords = [word.title() for word, _ in freq.most_common(6)]
    return best_cat, keywords


async def classify_and_extract_keywords(
    text: str,
    title: str = "",
    requested_category: Optional[str] = None,
) -> Tuple[str, List[str]]:
    """Classify document into an SRS category and identify key governance keywords."""
    preset = normalize_category(requested_category) if requested_category else "auto"
    fallback_cat, fallback_keywords = _heuristic_classify_and_keywords(text, title)
    final_category = fallback_cat if preset == "auto" else preset

    sample = (text or "")[:3500]
    try:
        from app.services.summarization_service import _call_llm

        system_prompt = (
            "You are a governance taxonomy classifier and keyword extractor. "
            "Classify the document into EXACTLY ONE category from: "
            "['Government Policy', 'Circular', 'Official Report', 'Notification', 'Scheme Document', 'Legal Document'] "
            "and extract 5 to 7 concise, high-value topic keywords or statutory entities. "
            "Respond ONLY in valid JSON: {\"category\": \"...\", \"keywords\": [\"...\"]}."
        )
        user_prompt = f"Title: {title}\n\nExcerpt:\n{sample}"
        raw = await _call_llm(system_prompt, user_prompt)

        clean = raw.strip()
        if clean.startswith("```json"):
            clean = clean[7:]
        elif clean.startswith("```"):
            clean = clean[3:]
        if clean.endswith("```"):
            clean = clean[:-3]
        parsed = json.loads(clean.strip())

        if preset == "auto" and parsed.get("category"):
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

    return final_category, fallback_keywords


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
