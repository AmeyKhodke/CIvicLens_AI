"""Transcription router: batch transcription, live chunked recording/transcription, speaker mapping."""
import os
import shutil
import subprocess
import uuid
import logging
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.middleware.audit import log_action
from app.middleware.auth import get_current_user, require_government_staff
from app.models.models import Meeting, MeetingStatus, TranscriptSegment, User
from app.schemas import SpeakerMapping, TranscriptSegmentOut
from app.services.diarization_service import diarize_and_merge
from app.services.whisper_service import transcribe_audio

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/meetings", tags=["Transcription"], dependencies=[Depends(require_government_staff)])


async def _run_transcription(meeting_id: str, db_url: str):
    """Background task: transcribe uploaded audio and store segments."""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
        if not meeting or not meeting.audio_file_path:
            return

        meeting.status = MeetingStatus.TRANSCRIBING
        db.commit()

        # Step 1: Transcribe with Whisper
        raw_segments = await transcribe_audio(meeting.audio_file_path, meeting.language)

        # Step 2: Speaker diarization (PyAnnote with turn-detection fallback)
        try:
            segments = await diarize_and_merge(meeting.audio_file_path, raw_segments)
        except Exception:
            segments = raw_segments

        # Step 3: Store segments
        for idx, seg in enumerate(segments):
            ts = TranscriptSegment(
                meeting_id=meeting_id,
                speaker=seg.get("speaker", "Speaker 1"),
                speaker_label=seg.get("speaker_label", "SPEAKER_00"),
                text=seg.get("text", ""),
                timestamp_start=seg.get("start"),
                timestamp_end=seg.get("end"),
                language=seg.get("language", meeting.language),
                segment_index=idx,
            )
            db.add(ts)

        meeting.status = MeetingStatus.TRANSCRIBED
        if segments:
            last_end = max((s.get("end") or 0) for s in segments)
            meeting.duration_seconds = int(last_end)

        db.commit()
    except Exception as e:
        meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
        if meeting:
            meeting.status = MeetingStatus.FAILED
            db.commit()
        raise e
    finally:
        db.close()


def _ensure_not_leader(user: User):
    role_val = user.role.value if hasattr(user.role, "value") else str(user.role)
    if role_val == "leader":
        raise HTTPException(status_code=403, detail="Public Leader role has read-only access.")


@router.post("/{meeting_id}/transcribe")
async def trigger_transcription(
    meeting_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _ensure_not_leader(current_user)
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if not meeting.audio_file_path:
        raise HTTPException(status_code=400, detail="No audio file uploaded")

    db.query(TranscriptSegment).filter(TranscriptSegment.meeting_id == meeting_id).delete()
    db.commit()

    background_tasks.add_task(_run_transcription, meeting_id, str(meeting_id))
    meeting.status = MeetingStatus.TRANSCRIBING
    db.commit()

    log_action(db, current_user.id, "TRANSCRIBE", "meeting", meeting_id)
    return {"detail": "Transcription started", "status": "transcribing"}


# ── Live Recording & Live Chunked Transcription ──

@router.post("/{meeting_id}/live/start")
async def start_live_recording(
    meeting_id: str,
    reset: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mark meeting as actively recording live audio."""
    _ensure_not_leader(current_user)
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    if reset:
        db.query(TranscriptSegment).filter(TranscriptSegment.meeting_id == meeting_id).delete()
        meeting.duration_seconds = 0

    meeting.status = MeetingStatus.RECORDING
    db.commit()
    log_action(db, current_user.id, "LIVE_RECORDING_START", "meeting", meeting_id, {"reset": reset})
    return {"detail": "Live recording started", "status": "recording"}


def _resequence_segments(db: Session, meeting_id: str) -> List[TranscriptSegment]:
    """Ensure DB segment_index matches chronological audio timestamp order."""
    rows = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.meeting_id == meeting_id)
        .all()
    )
    rows.sort(
        key=lambda r: (
            float(r.timestamp_start) if r.timestamp_start is not None else 0.0,
            float(r.timestamp_end) if r.timestamp_end is not None else 0.0,
            int(r.segment_index) if r.segment_index is not None else 0,
        )
    )
    for idx, row in enumerate(rows):
        row.segment_index = idx
    return rows


def _match_manual_speaker(
    start_ts: float,
    end_ts: float,
    session_segments: List[TranscriptSegment],
) -> tuple[str, str]:
    """Match an authoritative segment timestamp to user-selected manual speaker labels."""
    mid = (start_ts + end_ts) / 2.0
    best = min(
        session_segments,
        key=lambda s: abs((((s.timestamp_start or 0.0) + (s.timestamp_end or s.timestamp_start or 0.0)) / 2.0) - mid),
    )
    return best.speaker or "Speaker 1", best.speaker_label or "SPEAKER_00"


@router.post("/{meeting_id}/live/chunk", response_model=List[TranscriptSegmentOut])
async def transcribe_live_chunk(
    meeting_id: str,
    file: UploadFile = File(...),
    offset_seconds: float = Form(0.0),
    speaker: str = Form("Speaker 1"),
    speaker_label: str = Form("SPEAKER_00"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Receive a live audio slice from the browser, transcribe it via Whisper, and append segments."""
    _ensure_not_leader(current_user)
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    chunk_dir = os.path.join(settings.upload_dir, meeting_id, "chunks")
    os.makedirs(chunk_dir, exist_ok=True)
    ext = os.path.splitext(file.filename or "chunk.webm")[1].lower() or ".webm"
    chunk_path = os.path.join(chunk_dir, f"live_{uuid.uuid4().hex}{ext}")

    content = await file.read()
    if len(content) < 512:
        return []

    with open(chunk_path, "wb") as f:
        f.write(content)

    try:
        raw_segments = await transcribe_audio(chunk_path, meeting.language or "en")
    except Exception as exc:
        logger.warning(f"Live chunk transcription error for meeting {meeting_id}: {exc}")
        raise HTTPException(status_code=500, detail=f"Live transcription chunk failed: {str(exc)}")
    finally:
        if os.path.exists(chunk_path):
            try:
                os.remove(chunk_path)
            except OSError:
                pass

    existing_count = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.meeting_id == meeting_id)
        .count()
    )

    added_rows: List[TranscriptSegment] = []
    max_end = meeting.duration_seconds or 0

    for seg in raw_segments:
        text = (seg.get("text") or "").strip()
        if not text or not any(ch.isalnum() for ch in text):
            continue

        start_ts = round(offset_seconds + float(seg.get("start") or 0.0), 2)
        end_ts = round(offset_seconds + float(seg.get("end") or 0.0), 2)
        if end_ts <= start_ts:
            end_ts = round(start_ts + 2.0, 2)

        row = TranscriptSegment(
            meeting_id=meeting_id,
            speaker=speaker.strip() or "Speaker 1",
            speaker_label=speaker_label.strip() or "SPEAKER_00",
            text=text,
            timestamp_start=start_ts,
            timestamp_end=end_ts,
            language=seg.get("language", meeting.language or "en"),
            segment_index=existing_count + len(added_rows),
        )
        db.add(row)
        added_rows.append(row)
        if end_ts > max_end:
            max_end = int(end_ts)

    if added_rows:
        db.flush()
        _resequence_segments(db, meeting_id)

    if max_end > (meeting.duration_seconds or 0):
        meeting.duration_seconds = max_end

    db.commit()
    for row in added_rows:
        db.refresh(row)

    return [TranscriptSegmentOut.model_validate(r) for r in added_rows]


@router.post("/{meeting_id}/live/stop")
async def stop_live_recording(
    meeting_id: str,
    file: Optional[UploadFile] = File(None),
    duration_seconds: int = Form(0),
    baseline_segment_count: int = Form(0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Finalize live recording, optionally save master audio, and mark meeting as transcribed."""
    _ensure_not_leader(current_user)
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    if file is not None:
        upload_dir = os.path.join(settings.upload_dir, meeting_id)
        os.makedirs(upload_dir, exist_ok=True)
        ext = os.path.splitext(file.filename or "live_recording.webm")[1].lower() or ".webm"
        master_filename = f"live_recording{ext}"
        master_path = os.path.join(upload_dir, master_filename)
        with open(master_path, "wb") as f:
            shutil.copyfileobj(file.file, f)

        # Transcode MediaRecorder WebM -> MP3 with proper duration header so browsers show exact length & seek cleanly
        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin and ext == ".webm" and os.path.getsize(master_path) > 0:
            mp3_filename = "live_recording.mp3"
            mp3_path = os.path.join(upload_dir, mp3_filename)
            try:
                proc = subprocess.run(
                    [
                        ffmpeg_bin,
                        "-y",
                        "-i",
                        master_path,
                        "-vn",
                        "-acodec",
                        "libmp3lame",
                        "-b:a",
                        "128k",
                        mp3_path,
                    ],
                    capture_output=True,
                    timeout=120,
                    check=False,
                )
                if proc.returncode == 0 and os.path.exists(mp3_path) and os.path.getsize(mp3_path) > 512:
                    try:
                        os.remove(master_path)
                    except OSError:
                        pass
                    master_path = mp3_path
                    master_filename = mp3_filename
            except Exception as conv_err:
                logger.warning(f"MP3 transcode skipped for {meeting_id}: {conv_err}")

        meeting.audio_file_path = master_path
        meeting.original_filename = master_filename

    if duration_seconds and duration_seconds > (meeting.duration_seconds or 0):
        meeting.duration_seconds = duration_seconds

    segments = _resequence_segments(db, meeting_id)
    baseline_idx = max(0, min(baseline_segment_count, len(segments)))
    prior_segments = segments[:baseline_idx]
    session_segments = segments[baseline_idx:]
    time_offset = 0.0
    if prior_segments:
        time_offset = max(float(s.timestamp_end or s.timestamp_start or 0.0) for s in prior_segments)

    # Authoritatively re-transcribe the unbroken master recording so words aren't clipped across live chunk boundaries
    # and timestamps align cleanly with the saved audio timeline (falling back to live chunks if master fails).
    retranscribed_ok = False
    if meeting.audio_file_path and os.path.exists(meeting.audio_file_path) and os.path.getsize(meeting.audio_file_path) > 1024:
        try:
            raw_segments = await transcribe_audio(meeting.audio_file_path, meeting.language or "en")
            clean_raw = [
                seg for seg in raw_segments
                if (seg.get("text") or "").strip() and any(ch.isalnum() for ch in (seg.get("text") or ""))
            ]
            if clean_raw:
                session_speakers = {
                    (s.speaker_label or "SPEAKER_00", s.speaker or "Speaker 1")
                    for s in session_segments
                }
                multi_manual_speakers = len(session_speakers) > 1
                diarized = clean_raw if multi_manual_speakers else await diarize_and_merge(meeting.audio_file_path, clean_raw)
                diarized_labels = {d.get("speaker_label") for d in diarized if d.get("speaker_label")}
                single_custom_speaker = (
                    next(iter(session_speakers))
                    if len(session_speakers) == 1 and next(iter(session_speakers))[1] != "Speaker 1"
                    else None
                )

                for old_seg in session_segments:
                    db.delete(old_seg)
                db.flush()

                new_rows: List[TranscriptSegment] = []
                for idx, seg in enumerate(diarized):
                    text = (seg.get("text") or "").strip()
                    if not text:
                        continue
                    s_start = round(time_offset + float(seg.get("start") or 0.0), 2)
                    s_end = round(time_offset + float(seg.get("end") or 0.0), 2)
                    if s_end <= s_start:
                        s_end = round(s_start + 1.0, 2)

                    if multi_manual_speakers and session_segments:
                        spk_name, spk_label = _match_manual_speaker(s_start, s_end, session_segments)
                    elif single_custom_speaker and len(diarized_labels) <= 1:
                        spk_label, spk_name = single_custom_speaker
                    else:
                        spk_name = seg.get("speaker", "Speaker 1")
                        spk_label = seg.get("speaker_label", "SPEAKER_00")

                    row = TranscriptSegment(
                        meeting_id=meeting_id,
                        speaker=spk_name,
                        speaker_label=spk_label,
                        text=text,
                        timestamp_start=s_start,
                        timestamp_end=s_end,
                        language=seg.get("language", meeting.language or "en"),
                        segment_index=baseline_idx + idx,
                    )
                    db.add(row)
                    new_rows.append(row)

                db.flush()
                segments = _resequence_segments(db, meeting_id)
                if new_rows:
                    max_master_end = max(int(r.timestamp_end or 0) for r in new_rows)
                    if max_master_end > (meeting.duration_seconds or 0):
                        meeting.duration_seconds = max_master_end
                retranscribed_ok = len(new_rows) > 0
        except Exception as exc:
            logger.warning(f"Master audio re-transcription fallback to live chunks for {meeting_id}: {exc}")

    # Fallback: if master re-transcription didn't run or failed, run speaker diarization on live chunks
    if not retranscribed_ok:
        unique_labels = {s.speaker_label for s in session_segments if s.speaker_label}
        if len(session_segments) > 1 and unique_labels == {"SPEAKER_00"} and meeting.audio_file_path:
            try:
                raw_dicts = [
                    {
                        "text": s.text,
                        "start": s.timestamp_start or 0.0,
                        "end": s.timestamp_end or (s.timestamp_start or 0.0),
                        "speaker": s.speaker,
                        "speaker_label": s.speaker_label,
                    }
                    for s in session_segments
                ]
                diarized = await diarize_and_merge(meeting.audio_file_path, raw_dicts)
                for row, d in zip(session_segments, diarized):
                    row.speaker_label = d.get("speaker_label", row.speaker_label)
                    row.speaker = d.get("speaker", row.speaker)
            except Exception as exc:
                logger.warning(f"Post-live speaker diarization skipped for {meeting_id}: {exc}")

    seg_count = len(segments)
    meeting.status = MeetingStatus.TRANSCRIBED if seg_count > 0 else (
        MeetingStatus.UPLOADED if meeting.audio_file_path else MeetingStatus.SCHEDULED
    )
    db.commit()
    log_action(
        db,
        current_user.id,
        "LIVE_RECORDING_STOP",
        "meeting",
        meeting_id,
        {"segments": seg_count, "duration_seconds": meeting.duration_seconds},
    )
    return {
        "detail": "Live recording finalized",
        "status": meeting.status.value,
        "segments_count": seg_count,
        "duration_seconds": meeting.duration_seconds,
    }


@router.get("/{meeting_id}/transcript", response_model=List[TranscriptSegmentOut])
async def get_transcript(
    meeting_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")

    segments = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.meeting_id == meeting_id)
        .order_by(TranscriptSegment.timestamp_start.asc(), TranscriptSegment.segment_index.asc())
        .all()
    )
    log_action(db, current_user.id, "READ", "transcript", meeting_id)
    return [TranscriptSegmentOut.model_validate(s) for s in segments]


@router.put("/{meeting_id}/speakers")
async def map_speakers(
    meeting_id: str,
    mapping: SpeakerMapping,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Map speaker labels to real names (e.g. SPEAKER_00 -> 'Minister Sharma')."""
    _ensure_not_leader(current_user)
    segments = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.meeting_id == meeting_id)
        .all()
    )
    if not segments:
        raise HTTPException(status_code=404, detail="No transcript found")

    updated = 0
    for seg in segments:
        if seg.speaker_label in mapping.mappings:
            seg.speaker = mapping.mappings[seg.speaker_label]
            updated += 1

    db.commit()
    log_action(db, current_user.id, "UPDATE_SPEAKERS", "transcript", meeting_id, {"mappings": mapping.mappings})
    return {"detail": f"Updated {updated} segments with speaker names"}


@router.put("/{meeting_id}/segments/{segment_id}/speaker", response_model=TranscriptSegmentOut)
async def update_segment_speaker(
    meeting_id: str,
    segment_id: str,
    speaker: str = Form(...),
    speaker_label: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Reassign a single transcript segment's speaker name."""
    _ensure_not_leader(current_user)
    seg = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.id == segment_id, TranscriptSegment.meeting_id == meeting_id)
        .first()
    )
    if not seg:
        raise HTTPException(status_code=404, detail="Transcript segment not found")

    seg.speaker = speaker.strip() or seg.speaker
    if speaker_label is not None and speaker_label.strip():
        seg.speaker_label = speaker_label.strip()
    db.commit()
    db.refresh(seg)
    log_action(db, current_user.id, "UPDATE_SEGMENT_SPEAKER", "transcript", segment_id, {"speaker": seg.speaker})
    return TranscriptSegmentOut.model_validate(seg)
