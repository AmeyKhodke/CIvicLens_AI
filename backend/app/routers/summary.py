"""Summary router: generate, get, edit meeting summaries, and persist extracted action items."""
import re
from datetime import datetime
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.middleware.audit import log_action
from app.middleware.auth import get_current_user, require_government_staff
from app.models.models import (
    ActionItem,
    ActionStatus,
    Meeting,
    MeetingStatus,
    Sentiment,
    Summary,
    SummaryType,
    TranscriptSegment,
    User,
)
from app.schemas import SummarizeRequest, SummaryEdit, SummaryOut
from app.services.summarization_service import generate_summary

router = APIRouter(prefix="/meetings", tags=["Summary"], dependencies=[Depends(require_government_staff)])


def _parse_deadline(raw_deadline: Optional[str]) -> Optional[datetime]:
    """Best-effort parse of ISO or common date strings extracted by LLM."""
    if not raw_deadline:
        return None
    s = str(raw_deadline).strip()
    if not s or s.upper() in ("TBD", "N/A", "NONE", "PENDING"):
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%b %d, %Y", "%d %b %Y"):
        try:
            return datetime.strptime(s[:16], fmt)
        except ValueError:
            continue
    match = re.search(r"(\d{4}-\d{2}-\d{2})", s)
    if match:
        try:
            return datetime.strptime(match.group(1), "%Y-%m-%d")
        except ValueError:
            return None
    return None


def _sync_action_items(db: Session, meeting_id: str, extracted_items: list):
    """Persist LLM-extracted action items into ActionItem table without duplicating existing ones."""
    if not isinstance(extracted_items, list):
        return

    existing_descriptions = {
        a.description.strip().lower()
        for a in db.query(ActionItem).filter(ActionItem.meeting_id == meeting_id).all()
    }

    for item in extracted_items:
        if not isinstance(item, dict):
            desc = str(item).strip()
            assigned_to = "TBD"
            deadline_str = None
            priority = "medium"
        else:
            desc = (item.get("action") or item.get("description") or "").strip()
            assigned_to = (item.get("assigned_to") or "TBD").strip()
            deadline_str = item.get("deadline")
            priority = (item.get("priority") or "medium").lower()
            if priority not in ("low", "medium", "high", "critical"):
                priority = "medium"

        if not desc or desc.lower() in existing_descriptions:
            continue

        existing_descriptions.add(desc.lower())
        action_row = ActionItem(
            meeting_id=meeting_id,
            description=desc,
            assigned_to=assigned_to,
            deadline=_parse_deadline(deadline_str),
            status=ActionStatus.PENDING,
            priority=priority,
            notes="" if not deadline_str else f"Extracted deadline: {deadline_str}",
        )
        db.add(action_row)


async def _run_summarization(meeting_id: str, summary_type: str, language: str):
    """Background task: generate meeting summary using LLM and persist action items."""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
        if not meeting:
            return

        meeting.status = MeetingStatus.SUMMARIZING
        db.commit()

        segments = (
            db.query(TranscriptSegment)
            .filter(TranscriptSegment.meeting_id == meeting_id)
            .order_by(TranscriptSegment.segment_index)
            .all()
        )

        transcript_text = "\n".join(
            f"[{s.speaker}] ({s.timestamp_start:.1f}s - {s.timestamp_end:.1f}s): {s.text}"
            if s.timestamp_start is not None
            else f"[{s.speaker}]: {s.text}"
            for s in segments
        )

        result = await generate_summary(
            transcript=transcript_text,
            meeting_title=meeting.title,
            meeting_date=str(meeting.date),
            venue=meeting.venue,
            attendees=meeting.attendees or [],
            summary_type=summary_type,
            language=language,
        )

        structured = result.get("structured", {})
        target_type = SummaryType(summary_type)

        # Update existing un-finalized summary of the same type instead of stacking duplicate pills
        existing_list = (
            db.query(Summary)
            .filter(
                Summary.meeting_id == meeting_id,
                Summary.summary_type == target_type,
                Summary.is_finalized == False,  # noqa: E712
            )
            .order_by(Summary.created_at.desc())
            .all()
        )
        if existing_list:
            summary = existing_list[0]
            summary.language = language
            summary.content = structured
            summary.raw_text = result.get("raw_text", "")
            for stale in existing_list[1:]:
                db.delete(stale)
        else:
            summary = Summary(
                meeting_id=meeting_id,
                summary_type=target_type,
                language=language,
                content=structured,
                raw_text=result.get("raw_text", ""),
            )
            db.add(summary)

        # Persist extracted action items to action_items table
        _sync_action_items(db, meeting_id, structured.get("action_items", []))

        # Update meeting sentiment
        sentiment_val = structured.get("sentiment")
        if sentiment_val:
            try:
                meeting.sentiment = Sentiment(sentiment_val.lower())
            except ValueError:
                pass

        meeting.status = MeetingStatus.COMPLETED
        db.commit()
    except Exception as e:
        meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
        if meeting:
            meeting.status = MeetingStatus.TRANSCRIBED
            db.commit()
        raise e
    finally:
        db.close()


@router.post("/{meeting_id}/summarize")
async def trigger_summarization(
    meeting_id: str,
    req: SummarizeRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    seg_count = db.query(TranscriptSegment).filter(TranscriptSegment.meeting_id == meeting_id).count()
    if seg_count == 0:
        raise HTTPException(status_code=400, detail="No transcript found. Transcribe or record live audio first.")

    if meeting.status == MeetingStatus.SUMMARIZING:
        return {"detail": "Summarization already in progress", "summary_type": req.summary_type}

    meeting.status = MeetingStatus.SUMMARIZING
    db.commit()

    background_tasks.add_task(_run_summarization, meeting_id, req.summary_type, req.language or meeting.language or "en")
    log_action(db, current_user.id, "SUMMARIZE", "meeting", meeting_id, {"summary_type": req.summary_type})
    return {"detail": "Summarization started", "summary_type": req.summary_type}


@router.get("/{meeting_id}/summary", response_model=List[SummaryOut])
async def get_summaries(
    meeting_id: str,
    summary_type: str = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = db.query(Summary).filter(Summary.meeting_id == meeting_id)
    if summary_type:
        query = query.filter(Summary.summary_type == summary_type)
    summaries = query.order_by(Summary.created_at.desc()).all()
    log_action(db, current_user.id, "READ", "summary", meeting_id)
    return [SummaryOut.model_validate(s) for s in summaries]


@router.put("/{meeting_id}/summary/{summary_id}", response_model=SummaryOut)
async def edit_summary(
    meeting_id: str,
    summary_id: str,
    edit: SummaryEdit,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val == "leader":
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")

    summary = db.query(Summary).filter(
        Summary.id == summary_id, Summary.meeting_id == meeting_id
    ).first()
    if not summary:
        raise HTTPException(status_code=404, detail="Summary not found")

    if edit.content is not None:
        summary.content = edit.content
    if edit.raw_text is not None:
        summary.raw_text = edit.raw_text
    if edit.is_finalized is not None:
        summary.is_finalized = edit.is_finalized
        if edit.is_finalized:
            summary.finalized_by = current_user.id

    db.commit()
    db.refresh(summary)
    log_action(db, current_user.id, "UPDATE", "summary", summary_id)
    return SummaryOut.model_validate(summary)
