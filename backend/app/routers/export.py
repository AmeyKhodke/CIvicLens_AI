"""Export router: PDF, DOCX, JSON, Text export."""
import json
from io import BytesIO
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from app.database import get_db
from app.models.models import Meeting, Summary, ActionItem, User
from app.schemas import ExportRequest
from app.middleware.auth import get_current_user
from app.middleware.audit import log_action

router = APIRouter(prefix="/meetings", tags=["Export"])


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
    """Generate a PDF export using fpdf2."""
    try:
        from fpdf import FPDF
        from fpdf.enums import XPos, YPos
    except ImportError:
        raise HTTPException(status_code=500, detail="PDF library not installed")

    pdf = FPDF()
    pdf.add_page()
    pdf.set_auto_page_break(auto=True, margin=15)

    def write_heading(title_text: str):
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "B", 12)
        pdf.cell(pdf.epw, 8, _pdf_safe(title_text), new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    def write_body(body_text: str):
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", "", 10)
        pdf.multi_cell(pdf.epw, 6, _pdf_safe(body_text), new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    # Title
    pdf.set_font("Helvetica", "B", 16)
    pdf.cell(pdf.epw, 10, _pdf_safe("Official Minutes of Meeting (MoM)"), new_x=XPos.LMARGIN, new_y=YPos.NEXT, align="C")
    pdf.ln(4)

    # Meeting info
    write_body(f"Title: {meeting.title}")
    write_body(f"Date: {meeting.date}")
    write_body(f"Venue: {meeting.venue or meeting.platform or 'N/A'}")
    pdf.ln(5)

    # Summary content
    if summary and summary.content:
        content = summary.content

        if content.get("agenda_items"):
            write_heading("Agenda Items")
            for idx, item in enumerate(content["agenda_items"], 1):
                write_body(f"  {idx}. {item}")
            pdf.ln(3)

        if content.get("key_points"):
            write_heading("Key Discussion Points")
            for point in content["key_points"]:
                write_body(f"  - {point}")
            pdf.ln(3)

        if content.get("decisions"):
            write_heading("Decisions Taken")
            for dec in content["decisions"]:
                write_body(f"  - {dec}")
            pdf.ln(3)

        if content.get("flagged_items"):
            write_heading("Flagged / Unresolved Issues")
            for item in content["flagged_items"]:
                write_body(f"  - {item}")
            pdf.ln(3)

    # Action items
    if actions:
        write_heading("Action Items")
        pdf.set_font("Helvetica", "", 9)
        for a in actions:
            pdf.set_x(pdf.l_margin)
            pdf.multi_cell(
                pdf.epw,
                5,
                _pdf_safe(
                    f"  [{a.status.value.upper()}] {a.description} | "
                    f"Assigned: {a.assigned_to} | "
                    f"Deadline: {str(a.deadline)[:10] if a.deadline else 'N/A'}"
                ),
                new_x=XPos.LMARGIN,
                new_y=YPos.NEXT,
            )

    buf = BytesIO(pdf.output())
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="meeting_{meeting.id[:8]}.pdf"'}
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
