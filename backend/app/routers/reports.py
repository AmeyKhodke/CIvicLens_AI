"""Governance Reports & Analytics router: Document Summaries, Analytics, Complaint Reports, Scheme Reports (PDF/DOCX/XLSX/JSON)."""
from collections import Counter
from datetime import datetime
from typing import Any, Dict, List, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.database import get_db
from app.middleware.audit import get_client_ip, log_action
from app.middleware.auth import (
    get_allowed_confidentiality_levels,
    get_current_user,
    require_government_staff,
)
from app.models.models import (
    ActionItem,
    AuditLog,
    CitizenComplaint,
    ComplaintStatus,
    Document,
    GovernmentScheme,
    Meeting,
    RAGEvaluation,
    SchemeStatus,
    User,
    UserRole,
)
from app.schemas import (
    ComplaintCreate,
    ComplaintOut,
    ComplaintUpdate,
    SchemeCreate,
    SchemeOut,
    SchemeUpdate,
)
from app.services.complaint_service import auto_categorize_complaint
from app.services.report_service import (
    stream_excel_workbook,
    stream_structured_docx,
    stream_structured_pdf,
    strip_markdown,
    utc_stamp,
)

router = APIRouter(
    prefix="/api/reports",
    tags=["Governance Reports"],
    dependencies=[Depends(require_government_staff)],
)
citizen_router = APIRouter(prefix="/api/citizen", tags=["Citizen Portal"])


def _ensure_not_leader(user: User, action_desc: str = "modify records"):
    role_val = user.role.value if hasattr(user.role, "value") else str(user.role)
    if role_val.lower() == "leader":
        raise HTTPException(
            status_code=403,
            detail=f"Public Leader role has read-only access and cannot {action_desc}.",
        )


def _enum_str(val: Any, default: str = "") -> str:
    if val is None:
        return default
    return val.value if hasattr(val, "value") else str(val)


def _authorized_documents(db: Session, user: User) -> List[Document]:
    allowed = set(get_allowed_confidentiality_levels(user.role))
    docs = db.query(Document).order_by(Document.created_at.desc()).all()
    return [d for d in docs if _enum_str(d.confidentiality, "internal").lower() in allowed]


def _compute_analytics(db: Session, user: User) -> Dict[str, Any]:
    meetings = db.query(Meeting).order_by(Meeting.date.desc()).all()
    actions = db.query(ActionItem).all()
    docs = _authorized_documents(db, user)
    complaints = db.query(CitizenComplaint).order_by(CitizenComplaint.created_at.desc()).all()
    schemes = db.query(GovernmentScheme).order_by(GovernmentScheme.created_at.desc()).all()
    evals = db.query(RAGEvaluation).filter(RAGEvaluation.status == "completed").all()
    total_audits = db.query(AuditLog).count()

    # Meetings breakdown
    meeting_status_counts = Counter(_enum_str(m.status, "scheduled") for m in meetings)
    completed_meetings = meeting_status_counts.get("completed", 0)

    # Action items breakdown
    action_status_counts = Counter(_enum_str(a.status, "pending") for a in actions)
    now = datetime.utcnow()
    overdue_actions = sum(
        1
        for a in actions
        if a.deadline and a.deadline < now and _enum_str(a.status) != "completed"
    )

    # Document breakdown (RBAC-filtered)
    doc_cat_counts = Counter((d.category or "Official Report") for d in docs)
    doc_conf_counts = Counter(_enum_str(d.confidentiality, "internal").lower() for d in docs)
    ocr_docs = sum(1 for d in docs if d.ocr_applied)
    scheme_docs = [d for d in docs if (d.category or "").lower() == "scheme document"]

    # RAGAS averages (only across authorized docs)
    auth_doc_ids = {d.id for d in docs}
    auth_evals = [e for e in evals if e.document_id in auth_doc_ids]
    avg_rag_score = (
        round(sum(e.overall_score for e in auth_evals) / len(auth_evals), 4)
        if auth_evals
        else 0.0
    )

    # Complaints breakdown
    complaint_status_counts = Counter(_enum_str(c.status, "pending") for c in complaints)
    complaint_dept_counts = Counter((c.department or "General Administration") for c in complaints)

    # Schemes totals
    total_allocated = round(sum(float(s.budget_allocated or 0) for s in schemes), 2)
    total_utilized = round(sum(float(s.budget_utilized or 0) for s in schemes), 2)
    total_target_ben = sum(int(s.target_beneficiaries or 0) for s in schemes)
    total_reached_ben = sum(int(s.beneficiaries_reached or 0) for s in schemes)

    return {
        "generated_at": utc_stamp(),
        "meetings": {
            "total": len(meetings),
            "completed": completed_meetings,
            "completion_rate_pct": round((completed_meetings / len(meetings)) * 100, 1) if meetings else 0.0,
            "by_status": dict(meeting_status_counts),
        },
        "action_items": {
            "total": len(actions),
            "completed": action_status_counts.get("completed", 0),
            "in_progress": action_status_counts.get("in_progress", 0),
            "pending": action_status_counts.get("pending", 0),
            "escalated": action_status_counts.get("escalated", 0),
            "overdue": overdue_actions,
        },
        "documents": {
            "total_authorized": len(docs),
            "ocr_processed": ocr_docs,
            "scheme_documents": len(scheme_docs),
            "by_category": dict(doc_cat_counts),
            "by_confidentiality": dict(doc_conf_counts),
            "evaluated_count": len(auth_evals),
            "avg_rag_quality_score": avg_rag_score,
        },
        "complaints": {
            "total": len(complaints),
            "resolved": complaint_status_counts.get("resolved", 0),
            "pending": complaint_status_counts.get("pending", 0),
            "in_progress": complaint_status_counts.get("in_progress", 0),
            "escalated": complaint_status_counts.get("escalated", 0),
            "by_department": dict(complaint_dept_counts),
        },
        "schemes": {
            "total": len(schemes),
            "linked_scheme_documents": len(scheme_docs),
            "total_budget_allocated": total_allocated,
            "total_budget_utilized": total_utilized,
            "utilization_rate_pct": round((total_utilized / total_allocated) * 100, 1) if total_allocated > 0 else 0.0,
            "target_beneficiaries": total_target_ben,
            "beneficiaries_reached": total_reached_ben,
        },
        "audit_events_total": total_audits,
    }


def _validate_format(fmt: str) -> str:
    norm = (fmt or "pdf").strip().lower()
    if norm not in ("pdf", "docx", "xlsx", "json"):
        raise HTTPException(status_code=400, detail="Unsupported format. Use pdf, docx, xlsx, or json.")
    return norm


@router.get("/overview")
async def get_reports_overview(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return live cross-platform governance metrics for the Reports & Analytics Center."""
    return _compute_analytics(db, current_user)


# ── Citizen Complaint Endpoints ──

@router.get("/complaints", response_model=List[ComplaintOut])
async def list_complaints(
    status: Optional[str] = None,
    department: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(CitizenComplaint).order_by(CitizenComplaint.created_at.desc())
    rows = q.all()
    out = []
    for r in rows:
        st = _enum_str(r.status, "pending")
        if status and status != "all" and st.lower() != status.lower():
            continue
        if department and department != "all" and (r.department or "").lower() != department.lower():
            continue
        out.append(r)
    return out


@router.post("/complaints", response_model=ComplaintOut)
async def create_complaint(
    payload: ComplaintCreate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_not_leader(current_user, "register complaints")
    cat, dept, prio = await auto_categorize_complaint(
        title=payload.title,
        description=payload.description,
        requested_category=payload.category,
        requested_department=payload.department,
        requested_priority=payload.priority,
    )

    code = f"CMP-{datetime.utcnow().strftime('%y%m')}-{uuid.uuid4().hex[:5].upper()}"
    row = CitizenComplaint(
        tracking_code=code,
        citizen_name=(payload.citizen_name or current_user.full_name).strip(),
        contact=payload.contact.strip(),
        ward_or_location=payload.ward_or_location.strip(),
        department=dept,
        category=cat,
        title=payload.title.strip(),
        description=payload.description.strip(),
        priority=prio,
        status=ComplaintStatus.PENDING,
        assigned_to=payload.assigned_to.strip(),
        created_by=current_user.id,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    log_action(
        db,
        current_user.id,
        "CREATE",
        "complaint",
        row.id,
        {"tracking_code": code, "category": cat, "department": dept, "priority": prio},
        ip_address=get_client_ip(http_request),
    )
    return row


# ── Isolated Citizen Portal Endpoints (Strictly Row-Scoped to Citizen Owner) ──

@citizen_router.get("/complaints", response_model=List[ComplaintOut])
async def list_my_citizen_complaints(
    status: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return ONLY complaints filed by the currently authenticated citizen user."""
    rows = (
        db.query(CitizenComplaint)
        .filter(CitizenComplaint.created_by == current_user.id)
        .order_by(CitizenComplaint.created_at.desc())
        .all()
    )
    if status and status != "all":
        rows = [r for r in rows if _enum_str(r.status, "pending").lower() == status.lower()]
    return rows


@citizen_router.post("/complaints", response_model=ComplaintOut)
async def submit_citizen_complaint(
    payload: ComplaintCreate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Submit a civic grievance as a Citizen; AI auto-categorizes, prioritizes, and routes to department."""
    cat, dept, prio = await auto_categorize_complaint(
        title=payload.title,
        description=payload.description,
        requested_category="auto",
        requested_department="auto",
        requested_priority="auto",
    )

    code = f"CMP-{datetime.utcnow().strftime('%y%m')}-{uuid.uuid4().hex[:5].upper()}"
    row = CitizenComplaint(
        tracking_code=code,
        citizen_name=(payload.citizen_name or current_user.full_name or current_user.username).strip(),
        contact=(payload.contact or current_user.contact or "").strip(),
        ward_or_location=(payload.ward_or_location or current_user.department or "").strip(),
        department=dept,
        category=cat,
        title=payload.title.strip(),
        description=payload.description.strip(),
        priority=prio,
        status=ComplaintStatus.PENDING,
        assigned_to="",
        created_by=current_user.id,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    log_action(
        db,
        current_user.id,
        "CITIZEN_COMPLAINT_CREATE",
        "complaint",
        row.id,
        {"tracking_code": code, "category": cat, "department": dept, "priority": prio},
        ip_address=get_client_ip(http_request),
    )
    return row


@citizen_router.get("/complaints/track/{tracking_code}", response_model=ComplaintOut)
async def track_citizen_complaint(
    tracking_code: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Track complaint status by tracking code (strictly enforcing owner access for CITIZEN accounts)."""
    row = (
        db.query(CitizenComplaint)
        .filter(CitizenComplaint.tracking_code == tracking_code.strip().upper())
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Complaint tracking code not found")

    if current_user.role == UserRole.CITIZEN and row.created_by != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="Access denied: You can only track complaints submitted by your own citizen account.",
        )
    return row


@router.put("/complaints/{complaint_id}", response_model=ComplaintOut)
async def update_complaint(
    complaint_id: str,
    payload: ComplaintUpdate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_not_leader(current_user, "update complaints")
    row = db.query(CitizenComplaint).filter(CitizenComplaint.id == complaint_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Complaint not found")

    if payload.status:
        try:
            row.status = ComplaintStatus(payload.status.strip().lower())
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid complaint status: {payload.status}")
    if payload.priority and payload.priority.lower() in ("low", "medium", "high", "critical"):
        row.priority = payload.priority.lower()
    if payload.assigned_to is not None:
        row.assigned_to = payload.assigned_to.strip()
    if payload.resolution_notes is not None:
        row.resolution_notes = payload.resolution_notes.strip()
    if payload.department is not None and payload.department.strip():
        row.department = payload.department.strip()

    db.commit()
    db.refresh(row)

    log_action(
        db,
        current_user.id,
        "UPDATE",
        "complaint",
        row.id,
        {"tracking_code": row.tracking_code, "status": _enum_str(row.status)},
        ip_address=get_client_ip(http_request),
    )
    return row


# ── Government Scheme Endpoints ──

@router.get("/schemes", response_model=List[SchemeOut])
async def list_schemes(
    status: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = db.query(GovernmentScheme).order_by(GovernmentScheme.created_at.desc()).all()
    if status and status != "all":
        rows = [r for r in rows if _enum_str(r.status).lower() == status.lower()]
    return rows


@router.post("/schemes", response_model=SchemeOut)
async def create_scheme(
    payload: SchemeCreate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_not_leader(current_user, "create schemes")
    try:
        status_enum = SchemeStatus((payload.status or "active").strip().lower())
    except ValueError:
        status_enum = SchemeStatus.ACTIVE

    code = f"SCH-{datetime.utcnow().strftime('%y%m')}-{uuid.uuid4().hex[:5].upper()}"
    row = GovernmentScheme(
        scheme_code=code,
        name=payload.name.strip(),
        department=payload.department.strip() or "General Administration",
        category=payload.category.strip() or "Welfare & Infrastructure",
        status=status_enum,
        budget_allocated=max(0.0, float(payload.budget_allocated or 0.0)),
        budget_utilized=max(0.0, float(payload.budget_utilized or 0.0)),
        target_beneficiaries=max(0, int(payload.target_beneficiaries or 0)),
        beneficiaries_reached=max(0, int(payload.beneficiaries_reached or 0)),
        completion_percent=min(100.0, max(0.0, float(payload.completion_percent or 0.0))),
        document_id=payload.document_id or None,
        description=payload.description.strip(),
        created_by=current_user.id,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    log_action(
        db,
        current_user.id,
        "CREATE",
        "scheme",
        row.id,
        {"scheme_code": code, "name": row.name, "department": row.department},
        ip_address=get_client_ip(http_request),
    )
    return row


@router.put("/schemes/{scheme_id}", response_model=SchemeOut)
async def update_scheme(
    scheme_id: str,
    payload: SchemeUpdate,
    http_request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_not_leader(current_user, "update schemes")
    row = db.query(GovernmentScheme).filter(GovernmentScheme.id == scheme_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Scheme not found")

    if payload.status:
        try:
            row.status = SchemeStatus(payload.status.strip().lower())
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid scheme status: {payload.status}")
    if payload.budget_allocated is not None:
        row.budget_allocated = max(0.0, float(payload.budget_allocated))
    if payload.budget_utilized is not None:
        row.budget_utilized = max(0.0, float(payload.budget_utilized))
    if payload.target_beneficiaries is not None:
        row.target_beneficiaries = max(0, int(payload.target_beneficiaries))
    if payload.beneficiaries_reached is not None:
        row.beneficiaries_reached = max(0, int(payload.beneficiaries_reached))
    if payload.completion_percent is not None:
        row.completion_percent = min(100.0, max(0.0, float(payload.completion_percent)))
    if payload.description is not None:
        row.description = payload.description.strip()

    db.commit()
    db.refresh(row)

    log_action(
        db,
        current_user.id,
        "UPDATE",
        "scheme",
        row.id,
        {"scheme_code": row.scheme_code, "status": _enum_str(row.status)},
        ip_address=get_client_ip(http_request),
    )
    return row


# ── Cross-Platform Report Exports (PDF / DOCX / XLSX / JSON) ──

@router.get("/documents/export")
async def export_documents_portfolio(
    http_request: Request,
    format: str = Query("xlsx"),
    category: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export authorized Document Summaries & Intelligence Register (PDF, DOCX, XLSX, JSON)."""
    fmt = _validate_format(format)
    docs = _authorized_documents(db, current_user)
    if category and category.lower() != "all":
        docs = [d for d in docs if (d.category or "").lower() == category.lower()]

    stamp = datetime.utcnow().strftime("%Y%m%d_%H%M")
    log_action(
        db,
        current_user.id,
        "EXPORT",
        "report_documents",
        None,
        {"format": fmt, "count": len(docs), "category": category or "all"},
        ip_address=get_client_ip(http_request),
    )

    if fmt == "json":
        return {
            "report_type": "Document Summaries Portfolio",
            "exported_at": utc_stamp(),
            "total_documents": len(docs),
            "documents": [
                {
                    "id": d.id,
                    "title": d.title or d.filename,
                    "filename": d.filename,
                    "category": d.category or "Official Report",
                    "confidentiality": _enum_str(d.confidentiality, "internal"),
                    "status": _enum_str(d.status),
                    "pages": d.page_count,
                    "ocr_applied": bool(d.ocr_applied),
                    "keywords": d.keywords or [],
                    "summary": d.summary or "",
                    "created_at": str(d.created_at),
                }
                for d in docs
            ],
        }

    headers = ["Title", "Category", "Clearance", "Status", "Pages", "OCR", "Keywords", "Executive Summary"]
    rows = [
        [
            d.title or d.filename,
            d.category or "Official Report",
            _enum_str(d.confidentiality, "internal").upper(),
            _enum_str(d.status).upper(),
            d.page_count or 1,
            "Yes" if d.ocr_applied else "No",
            ", ".join(str(k) for k in (d.keywords or [])),
            strip_markdown(d.summary)[:1200] if d.summary else "Pending",
        ]
        for d in docs
    ] or [["No authorized documents found", "", "", "", "", "", "", ""]]

    fname = f"civiclens_documents_report_{stamp}.{fmt}"
    kv = [
        ("Generated By", f"{current_user.full_name} (@{current_user.username})"),
        ("Authorized Documents", len(docs)),
        ("Filter Category", category or "All Categories"),
    ]
    if fmt == "xlsx":
        return stream_excel_workbook(
            filename=fname,
            sheets=[
                {
                    "title": "Document Summaries",
                    "banner": "CivicLens AI — Document Summaries & Knowledge Portfolio",
                    "subtitle": f"Generated: {utc_stamp()} | Authorized Records: {len(docs)}",
                    "headers": headers,
                    "rows": rows,
                }
            ],
        )

    sections = [
        {
            "heading": "Authorized Documents Index",
            "headers": ["Document Title", "Category", "Clearance", "Status", "Pages"],
            "rows": [
                [
                    d.title or d.filename,
                    d.category or "Official Report",
                    _enum_str(d.confidentiality, "internal").upper(),
                    _enum_str(d.status).upper(),
                    d.page_count or 1,
                ]
                for d in docs
            ]
            or [["No authorized documents found", "", "", "", ""]],
        }
    ]
    for d in docs:
        conf_str = _enum_str(d.confidentiality, "internal").upper()
        kw_str = ", ".join(str(k) for k in (d.keywords or [])) or "None extracted"
        sections.append(
            {
                "page_break": True,
                "heading": f"Document Brief: {d.title or d.filename}",
                "meta_kv": [
                    ("Category / Clearance", f"{d.category or 'Official Report'}  |  {conf_str}"),
                    ("Pages / Language / OCR", f"{d.page_count or 1} pages  |  {str(d.language or 'en').upper()}  |  {'OCR Applied' if d.ocr_applied else 'Digital Text'}"),
                    ("Keywords", kw_str),
                ],
                "markdown": d.summary or "No summary generated yet.",
            }
        )
    if fmt == "pdf":
        return stream_structured_pdf(fname, "CivicLens AI — Document Summaries Report", f"Generated {utc_stamp()}", kv, sections)
    return stream_structured_docx(fname, "CivicLens AI — Document Summaries Report", f"Generated {utc_stamp()}", kv, sections)


@router.get("/analytics/export")
async def export_governance_analytics(
    http_request: Request,
    format: str = Query("xlsx"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export Governance & Performance Analytics Report (PDF, DOCX, XLSX, JSON)."""
    fmt = _validate_format(format)
    analytics = _compute_analytics(db, current_user)
    meetings = db.query(Meeting).order_by(Meeting.date.desc()).all()
    actions = db.query(ActionItem).all()
    stamp = datetime.utcnow().strftime("%Y%m%d_%H%M")

    log_action(
        db,
        current_user.id,
        "EXPORT",
        "report_analytics",
        None,
        {"format": fmt},
        ip_address=get_client_ip(http_request),
    )

    if fmt == "json":
        return analytics

    kpi_rows = [
        ["Total Meetings", analytics["meetings"]["total"]],
        ["Completed Meetings", f"{analytics['meetings']['completed']} ({analytics['meetings']['completion_rate_pct']}%)"],
        ["Total Action Items", analytics["action_items"]["total"]],
        ["Action Items Completed", analytics["action_items"]["completed"]],
        ["Action Items Overdue", analytics["action_items"]["overdue"]],
        ["Authorized Documents", analytics["documents"]["total_authorized"]],
        ["OCR Processed Documents", analytics["documents"]["ocr_processed"]],
        ["Evaluated RAG Documents", analytics["documents"]["evaluated_count"]],
        ["Average RAG Quality Score", f"{round(analytics['documents']['avg_rag_quality_score'] * 100, 1)}%"],
        ["Registered Citizen Complaints", analytics["complaints"]["total"]],
        ["Resolved Complaints", analytics["complaints"]["resolved"]],
        ["Tracked Government Schemes", analytics["schemes"]["total"]],
        ["Scheme Budget Utilization", f"{analytics['schemes']['utilization_rate_pct']}%"],
        ["Audit Trail Events Logged", analytics["audit_events_total"]],
    ]

    meeting_rows = [
        [
            m.title,
            str(m.date)[:10],
            m.venue or m.platform or "N/A",
            _enum_str(m.status).upper(),
            _enum_str(m.sentiment, "N/A"),
            len(m.action_items) if m.action_items else 0,
        ]
        for m in meetings
    ] or [["No meetings recorded", "", "", "", "", 0]]

    action_rows = [
        [
            a.description,
            a.assigned_to or "TBD",
            str(a.deadline)[:10] if a.deadline else "N/A",
            (a.priority or "medium").upper(),
            _enum_str(a.status).upper(),
        ]
        for a in actions
    ] or [["No action items recorded", "", "", "", ""]]

    fname = f"civiclens_governance_analytics_{stamp}.{fmt}"
    kv = [
        ("Generated By", f"{current_user.full_name} (@{current_user.username})"),
        ("Report Scope", "Platform-wide Meetings, Action SLA, Documents, RAG Quality & Governance KPIs"),
    ]
    if fmt == "xlsx":
        return stream_excel_workbook(
            filename=fname,
            sheets=[
                {
                    "title": "Executive KPIs",
                    "banner": "CivicLens AI — Governance & Performance Analytics",
                    "subtitle": f"Generated: {utc_stamp()} | Prepared by @{current_user.username}",
                    "headers": ["Performance Metric", "Value"],
                    "rows": kpi_rows,
                },
                {
                    "title": "Meetings Performance",
                    "banner": "Meetings & Decision Execution Log",
                    "subtitle": f"Total Meetings: {len(meetings)}",
                    "headers": ["Meeting Title", "Date", "Venue / Platform", "Status", "Sentiment", "Action Items"],
                    "rows": meeting_rows,
                },
                {
                    "title": "Action Items SLA",
                    "banner": "Action Items Accountability Tracker",
                    "subtitle": f"Overdue Items: {analytics['action_items']['overdue']}",
                    "headers": ["Description", "Assigned To", "Deadline", "Priority", "Status"],
                    "rows": action_rows,
                },
            ],
        )

    sections = [
        {"heading": "Platform Performance KPIs", "headers": ["Metric", "Value"], "rows": kpi_rows},
        {"heading": "Meetings Summary", "headers": ["Title", "Date", "Venue", "Status", "Sentiment", "Actions"], "rows": meeting_rows},
        {"heading": "Action Items Breakdown", "headers": ["Action", "Owner", "Deadline", "Priority", "Status"], "rows": action_rows},
    ]
    if fmt == "pdf":
        return stream_structured_pdf(fname, "CivicLens AI — Governance Analytics Report", f"Generated {utc_stamp()}", kv, sections)
    return stream_structured_docx(fname, "CivicLens AI — Governance Analytics Report", f"Generated {utc_stamp()}", kv, sections)


@router.get("/complaints/export")
async def export_complaints_report(
    http_request: Request,
    format: str = Query("xlsx"),
    status: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export Citizen Complaint Register & Resolution Report (PDF, DOCX, XLSX, JSON)."""
    fmt = _validate_format(format)
    rows_db = db.query(CitizenComplaint).order_by(CitizenComplaint.created_at.desc()).all()
    if status and status != "all":
        rows_db = [r for r in rows_db if _enum_str(r.status).lower() == status.lower()]

    stamp = datetime.utcnow().strftime("%Y%m%d_%H%M")
    log_action(
        db,
        current_user.id,
        "EXPORT",
        "report_complaints",
        None,
        {"format": fmt, "count": len(rows_db), "status": status or "all"},
        ip_address=get_client_ip(http_request),
    )

    if fmt == "json":
        return {
            "report_type": "Citizen Complaint Report",
            "exported_at": utc_stamp(),
            "total": len(rows_db),
            "complaints": [ComplaintOut.model_validate(c).model_dump(mode="json") for c in rows_db],
        }

    status_counts = Counter(_enum_str(c.status, "pending") for c in rows_db)
    headers = ["Tracking Code", "Title", "Citizen", "Ward / Location", "Department", "Priority", "Status", "Assigned To", "Resolution Notes"]
    table_rows = [
        [
            c.tracking_code,
            c.title,
            c.citizen_name,
            c.ward_or_location or "N/A",
            c.department,
            (c.priority or "medium").upper(),
            _enum_str(c.status, "pending").upper(),
            c.assigned_to or "Unassigned",
            c.resolution_notes or "",
        ]
        for c in rows_db
    ] or [["No complaints recorded yet", "", "", "", "", "", "", "", ""]]

    fname = f"civiclens_complaints_report_{stamp}.{fmt}"
    kv = [
        ("Generated By", f"{current_user.full_name} (@{current_user.username})"),
        ("Total Complaints", len(rows_db)),
        ("Resolved / Pending / Escalated", f"{status_counts.get('resolved', 0)} / {status_counts.get('pending', 0)} / {status_counts.get('escalated', 0)}"),
    ]
    if fmt == "xlsx":
        return stream_excel_workbook(
            filename=fname,
            sheets=[
                {
                    "title": "Complaint Register",
                    "banner": "CivicLens AI — Citizen Grievance & Complaint Report",
                    "subtitle": f"Generated: {utc_stamp()} | Total: {len(rows_db)}",
                    "headers": headers,
                    "rows": table_rows,
                }
            ],
        )

    sections = [{"heading": "Citizen Complaint Register", "headers": headers[:7], "rows": [r[:7] for r in table_rows]}]
    if fmt == "pdf":
        return stream_structured_pdf(fname, "CivicLens AI — Citizen Complaint Report", f"Generated {utc_stamp()}", kv, sections)
    return stream_structured_docx(fname, "CivicLens AI — Citizen Complaint Report", f"Generated {utc_stamp()}", kv, sections)


@router.get("/schemes/export")
async def export_schemes_report(
    http_request: Request,
    format: str = Query("xlsx"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export Government Scheme Implementation & Scheme Document Portfolio Report (PDF, DOCX, XLSX, JSON)."""
    fmt = _validate_format(format)
    schemes = db.query(GovernmentScheme).order_by(GovernmentScheme.created_at.desc()).all()
    scheme_docs = [
        d
        for d in _authorized_documents(db, current_user)
        if (d.category or "").lower() == "scheme document"
    ]
    stamp = datetime.utcnow().strftime("%Y%m%d_%H%M")

    log_action(
        db,
        current_user.id,
        "EXPORT",
        "report_schemes",
        None,
        {"format": fmt, "schemes_count": len(schemes), "scheme_docs_count": len(scheme_docs)},
        ip_address=get_client_ip(http_request),
    )

    if fmt == "json":
        return {
            "report_type": "Government Schemes Implementation Report",
            "exported_at": utc_stamp(),
            "schemes": [SchemeOut.model_validate(s).model_dump(mode="json") for s in schemes],
            "scheme_documents": [
                {
                    "id": d.id,
                    "title": d.title or d.filename,
                    "confidentiality": _enum_str(d.confidentiality, "internal"),
                    "keywords": d.keywords or [],
                    "summary": d.summary or "",
                }
                for d in scheme_docs
            ],
        }

    scheme_headers = [
        "Scheme Code",
        "Scheme Name",
        "Department",
        "Status",
        "Budget Allocated",
        "Budget Utilized",
        "Target Beneficiaries",
        "Reached",
        "Progress %",
    ]
    scheme_rows = [
        [
            s.scheme_code,
            s.name,
            s.department,
            _enum_str(s.status, "active").upper(),
            round(float(s.budget_allocated or 0), 2),
            round(float(s.budget_utilized or 0), 2),
            s.target_beneficiaries or 0,
            s.beneficiaries_reached or 0,
            f"{round(float(s.completion_percent or 0), 1)}%",
        ]
        for s in schemes
    ] or [["No structured schemes recorded yet", "", "", "", 0, 0, 0, 0, "0%"]]

    doc_headers = ["Title", "Clearance", "Keywords", "Summary Excerpt"]
    doc_rows = [
        [
            d.title or d.filename,
            _enum_str(d.confidentiality, "internal").upper(),
            ", ".join(str(k) for k in (d.keywords or [])),
            strip_markdown(d.summary)[:800] if d.summary else "Pending",
        ]
        for d in scheme_docs
    ] or [["No Scheme Document files uploaded yet", "", "", ""]]

    total_alloc = round(sum(float(s.budget_allocated or 0) for s in schemes), 2)
    total_util = round(sum(float(s.budget_utilized or 0) for s in schemes), 2)

    fname = f"civiclens_schemes_report_{stamp}.{fmt}"
    kv = [
        ("Generated By", f"{current_user.full_name} (@{current_user.username})"),
        ("Tracked Schemes / Scheme Documents", f"{len(schemes)} / {len(scheme_docs)}"),
        ("Budget Allocated / Utilized", f"Rs. {total_alloc:,.2f} / Rs. {total_util:,.2f}"),
    ]
    if fmt == "xlsx":
        return stream_excel_workbook(
            filename=fname,
            sheets=[
                {
                    "title": "Scheme Implementation",
                    "banner": "CivicLens AI — Government Schemes Implementation Report",
                    "subtitle": f"Generated: {utc_stamp()} | Tracked Schemes: {len(schemes)}",
                    "headers": scheme_headers,
                    "rows": scheme_rows,
                },
                {
                    "title": "Scheme Documents",
                    "banner": "Authorized Scheme Documents (Document Intelligence)",
                    "subtitle": f"Matching 'Scheme Document' Files: {len(scheme_docs)}",
                    "headers": doc_headers,
                    "rows": doc_rows,
                },
            ],
        )

    sections = [
        {"heading": "Scheme Implementation Tracker", "headers": scheme_headers, "rows": scheme_rows},
        {"heading": "Uploaded Scheme Documents", "headers": doc_headers[:3], "rows": [r[:3] for r in doc_rows]},
    ]
    if fmt == "pdf":
        return stream_structured_pdf(fname, "CivicLens AI — Government Schemes Report", f"Generated {utc_stamp()}", kv, sections)
    return stream_structured_docx(fname, "CivicLens AI — Government Schemes Report", f"Generated {utc_stamp()}", kv, sections)
