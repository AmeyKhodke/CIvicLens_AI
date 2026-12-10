"""Export router: PDF, DOCX, JSON, Text export."""
import json
from io import BytesIO
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from app.database import get_db
from app.models.models import Meeting, Summary, ActionItem, User
from app.schemas import ExportRequest
from app.middleware.auth import get_current_user, require_government_staff
from app.middleware.audit import log_action
from app.services.report_service import stream_excel_workbook, stream_structured_pdf, utc_stamp

router = APIRouter(prefix="/meetings", tags=["Export"], dependencies=[Depends(require_government_staff)])


def _pdf_safe(text: str) -> str:
    """Normalize Unicode punctuation/emojis so built-in FPDF Helvetica never raises UnicodeEncodeError."""
    if not text:
        return ""
    replacements = {
        "—": "-",
        "–": "-",
        "•": "*",
        "’": "'",
        "‘": "'",
        "“": '"',
        "”": '"',
        "→": "->",
        "₹": "Rs.",
    }
    for src, dst in replacements.items():
        text = text.replace(src, dst)
    return text.encode("latin-1", errors="replace").decode("latin-1")


@router.get("/{meeting_id}/export")
async def export_meeting(
    meeting_id: str,
    format: str = "json",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    summary = db.query(Summary).filter(Summary.meeting_id == meeting_id).order_by(Summary.created_at.desc()).first()
    actions = db.query(ActionItem).filter(ActionItem.meeting_id == meeting_id).all()

    log_action(db, current_user.id, "EXPORT", "meeting", meeting_id, {"format": format})

    if format == "json":
        return _export_json(meeting, summary, actions)
    elif format == "text":
        return _export_text(meeting, summary, actions)
    elif format == "pdf":
        return _export_pdf(meeting, summary, actions)
    elif format == "docx":
        return _export_docx(meeting, summary, actions)
    elif format == "xlsx":
        return _export_xlsx(meeting, summary, actions)
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported format: {format}")


def _export_json(meeting, summary, actions):
    data = {
        "meeting": {
            "title": meeting.title,
            "date": str(meeting.date),
            "venue": meeting.venue,
            "platform": meeting.platform,
            "attendees": meeting.attendees or [],
        },
        "summary": summary.content if summary else {},
        "action_items": [
            {
                "description": a.description,
                "assigned_to": a.assigned_to,
                "deadline": str(a.deadline) if a.deadline else None,
                "status": a.status.value,
                "priority": a.priority,
            }
            for a in actions
        ],
    }
    return data


def _export_text(meeting, summary, actions):
    lines = []
    lines.append("=" * 60)
    lines.append(f"MEETING SUMMARY REPORT")
    lines.append("=" * 60)
    lines.append(f"📌 Title: {meeting.title}")
    lines.append(f"📅 Date: {meeting.date}")
    lines.append(f"📍 Venue: {meeting.venue or meeting.platform}")
    lines.append(f"👥 Attendees: {', '.join(a.get('name', '') for a in (meeting.attendees or []))}")
    lines.append("")

    if summary and summary.content:
        content = summary.content

        if content.get("agenda_items"):
            lines.append("🗂 AGENDA ITEMS:")
            for i, item in enumerate(content["agenda_items"], 1):
                lines.append(f"  {i}. {item}")
            lines.append("")

        if content.get("key_points"):
            lines.append("📝 KEY DISCUSSION POINTS:")
            for point in content["key_points"]:
                lines.append(f"  • {point}")
            lines.append("")

        if content.get("decisions"):
            lines.append("✅ DECISIONS TAKEN:")
            for dec in content["decisions"]:
                lines.append(f"  • {dec}")
            lines.append("")

    if actions:
        lines.append("📌 ACTION ITEMS:")
        lines.append(f"  {'Action':<40} {'Assigned To':<20} {'Deadline':<15} {'Status':<10}")
        lines.append(f"  {'-'*40} {'-'*20} {'-'*15} {'-'*10}")
        for a in actions:
            lines.append(
                f"  {a.description[:40]:<40} {a.assigned_to:<20} "
                f"{str(a.deadline)[:10] if a.deadline else 'N/A':<15} {a.status.value:<10}"
            )
        lines.append("")

    if summary and summary.content:
        if summary.content.get("flagged_items"):
            lines.append("⚠️ FLAGGED ITEMS:")
            for item in summary.content["flagged_items"]:
                lines.append(f"  • {item}")
            lines.append("")

    lines.append("=" * 60)
    text = "\n".join(lines)

    return StreamingResponse(
        BytesIO(text.encode("utf-8")),
        media_type="text/plain",
        headers={"Content-Disposition": f'attachment; filename="meeting_{meeting.id[:8]}.txt"'}
    )


def _export_pdf(meeting, summary, actions):
    """Generate a structured, Unicode-capable official MoM PDF report."""
    content = summary.content if (summary and isinstance(summary.content, dict)) else {}
    attendees_str = ", ".join(a.get("name", "") for a in (meeting.attendees or []) if a.get("name")) or "N/A"
    conf_val = meeting.confidentiality.value if hasattr(meeting.confidentiality, "value") else str(meeting.confidentiality or "internal")

    kv_rows = [
        ("Meeting Title", meeting.title),
        ("Date & Time", str(meeting.date)[:19]),
        ("Venue / Platform", meeting.venue or meeting.platform or "N/A"),
        ("Confidentiality / Lang", f"{conf_val.upper()}  |  {str(meeting.language or 'en').upper()}"),
        ("Attendees", attendees_str),
    ]

    sections = []
    if content.get("agenda_items"):
        sections.append({"heading": "Agenda Items", "items": [str(x) for x in content["agenda_items"]]})
    if content.get("key_points"):
        sections.append({"heading": "Key Discussion Points", "items": [str(x) for x in content["key_points"]]})
    if content.get("decisions"):
        sections.append({"heading": "Decisions Taken", "items": [str(x) for x in content["decisions"]]})
    if content.get("flagged_items"):
        sections.append({"heading": "Flagged / Unresolved Issues", "items": [str(x) for x in content["flagged_items"]]})
    if not content and summary and summary.raw_text:
        sections.append({"heading": "Meeting Summary", "markdown": summary.raw_text})

    if actions:
        sections.append(
            {
                "heading": "Action Items & Ownership",
                "headers": ["Action Item", "Assigned To", "Deadline", "Priority", "Status"],
                "rows": [
                    [
                        a.description,
                        a.assigned_to or "TBD",
                        str(a.deadline)[:10] if a.deadline else "N/A",
                        (a.priority or "medium").upper(),
                        a.status.value.upper() if hasattr(a.status, "value") else str(a.status).upper(),
                    ]
                    for a in actions
                ],
            }
        )

    return stream_structured_pdf(
        filename=f"meeting_{meeting.id[:8]}.pdf",
        title="CivicLens AI - Official Minutes of Meeting (MoM)",
        subtitle=f"Generated {utc_stamp()}  |  Confidentiality: {conf_val.upper()}",
        kv_rows=kv_rows,
        sections=sections,
    )


def _export_docx(meeting, summary, actions):
    """Generate a DOCX export."""
    try:
        from docx import Document
    except ImportError:
        raise HTTPException(status_code=500, detail="DOCX library not installed")

    doc = Document()
    doc.add_heading("Official Minutes of Meeting (MoM)", 0)

    doc.add_paragraph(f"Title: {meeting.title}")
    doc.add_paragraph(f"Date: {meeting.date}")
    doc.add_paragraph(f"Venue: {meeting.venue or meeting.platform or 'N/A'}")

    if summary and summary.content:
        content = summary.content
        if content.get("agenda_items"):
            doc.add_heading("Agenda Items", level=1)
            for item in content["agenda_items"]:
                doc.add_paragraph(str(item), style="List Bullet")

        if content.get("key_points"):
            doc.add_heading("Key Discussion Points", level=1)
            for point in content["key_points"]:
                doc.add_paragraph(str(point), style="List Bullet")

        if content.get("decisions"):
            doc.add_heading("Decisions Taken", level=1)
            for dec in content["decisions"]:
                doc.add_paragraph(str(dec), style="List Bullet")

        if content.get("flagged_items"):
            doc.add_heading("Flagged / Unresolved Issues", level=1)
            for item in content["flagged_items"]:
                doc.add_paragraph(str(item), style="List Bullet")

    if actions:
        doc.add_heading("Action Items", level=1)
        table = doc.add_table(rows=1, cols=4)
        table.style = "Table Grid"
        hdr = table.rows[0].cells
        hdr[0].text = "Action"
        hdr[1].text = "Assigned To"
        hdr[2].text = "Deadline"
        hdr[3].text = "Status"
        for a in actions:
            row = table.add_row().cells
            row[0].text = a.description
            row[1].text = a.assigned_to
            row[2].text = str(a.deadline)[:10] if a.deadline else "N/A"
            row[3].text = a.status.value

    buf = BytesIO()
    doc.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="meeting_{meeting.id[:8]}.docx"'}
    )


def _export_xlsx(meeting, summary, actions):
    """Generate a styled multi-sheet Excel (.xlsx) MoM report."""
    content = summary.content if (summary and isinstance(summary.content, dict)) else {}
    attendees_str = ", ".join(a.get("name", "") for a in (meeting.attendees or []) if a.get("name")) or "N/A"
    conf_val = meeting.confidentiality.value if hasattr(meeting.confidentiality, "value") else str(meeting.confidentiality or "internal")

    overview_rows = [
        ["Meeting Title", meeting.title],
        ["Date & Time", str(meeting.date)],
        ["Venue / Platform", meeting.venue or meeting.platform or "N/A"],
        ["Language", meeting.language or "en"],
        ["Confidentiality", conf_val.upper()],
        ["Status", meeting.status.value if hasattr(meeting.status, "value") else str(meeting.status)],
        ["Attendees", attendees_str],
        ["Sentiment", str(content.get("sentiment") or (meeting.sentiment.value if meeting.sentiment else "N/A"))],
    ]

    for idx, item in enumerate(content.get("agenda_items") or [], 1):
        overview_rows.append([f"Agenda Item {idx}", str(item)])
    for idx, point in enumerate(content.get("key_points") or [], 1):
        overview_rows.append([f"Key Point {idx}", str(point)])
    for idx, dec in enumerate(content.get("decisions") or [], 1):
        overview_rows.append([f"Decision {idx}", str(dec)])
    for idx, flag in enumerate(content.get("flagged_items") or [], 1):
        overview_rows.append([f"Flagged Item {idx}", str(flag)])

    action_rows = [
        [
            a.description,
            a.assigned_to or "TBD",
            a.assigned_to_designation or "",
            str(a.deadline)[:10] if a.deadline else "N/A",
            (a.priority or "medium").upper(),
            a.status.value if hasattr(a.status, "value") else str(a.status),
            a.notes or "",
        ]
        for a in actions
    ] or [["No action items recorded", "", "", "", "", "", ""]]

    return stream_excel_workbook(
        filename=f"meeting_{meeting.id[:8]}.xlsx",
        sheets=[
            {
                "title": "Minutes & Summary",
                "banner": f"CivicLens AI — Official Minutes of Meeting: {meeting.title}",
                "subtitle": f"Date: {str(meeting.date)[:19]} | Venue: {meeting.venue or meeting.platform or 'N/A'}",
                "headers": ["Section / Field", "Details"],
                "rows": overview_rows,
            },
            {
                "title": "Action Items",
                "banner": "Meeting Action Items & Accountability Tracker",
                "subtitle": f"Total Action Items: {len(actions)}",
                "headers": ["Action Description", "Assigned To", "Designation", "Deadline", "Priority", "Status", "Notes"],
                "rows": action_rows,
            },
        ],
    )
