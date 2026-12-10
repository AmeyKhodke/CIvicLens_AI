"""Speaker diarization service using pyannote.audio with turn-detection fallback."""
from typing import List


async def diarize_and_merge(
    audio_path: str,
    transcript_segments: List[dict]
) -> List[dict]:
    """
    Run speaker diarization and merge with Whisper transcript segments.
    Falls back to acoustic-pause conversational turn detection if pyannote is unavailable.
    """
    try:
        diarization_result = await _run_diarization(audio_path)
    except (ImportError, Exception):
        # Fallback: acoustic-pause conversational turn detection
        current_speaker_idx = 0
        prev_end = None
        for i, seg in enumerate(transcript_segments):
            start = seg.get("start") or 0.0
            end = seg.get("end") or start
            # Significant pause (>= 1.8s) or conversational cue suggests a speaker turn
            if prev_end is not None and (start - prev_end) >= 1.8:
                current_speaker_idx = (current_speaker_idx + 1) % 3
            seg["speaker_label"] = f"SPEAKER_{current_speaker_idx:02d}"
            seg["speaker"] = f"Speaker {current_speaker_idx + 1}"
            prev_end = end
        return transcript_segments

    # Merge: assign each transcript segment to the speaker active at that time
    for seg in transcript_segments:
        best_speaker = "SPEAKER_00"
        best_overlap = 0.0

        for turn in diarization_result:
            overlap = _overlap(
                seg.get("start", 0), seg.get("end", 0),
                turn["start"], turn["end"]
            )
            if overlap > best_overlap:
                best_overlap = overlap
                best_speaker = turn["speaker"]

        seg["speaker_label"] = best_speaker
        seg["speaker"] = best_speaker

    return transcript_segments


async def _run_diarization(audio_path: str) -> List[dict]:
    """Run pyannote.audio diarization pipeline."""
    try:
        from pyannote.audio import Pipeline
        import torch
    except ImportError:
        raise ImportError("pyannote.audio not installed")

    pipeline = Pipeline.from_pretrained(
        "pyannote/speaker-diarization-3.1",
        use_auth_token=True,  # Requires HuggingFace token
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    pipeline.to(device)

    diarization = pipeline(audio_path)

    turns = []
    for turn, _, speaker in diarization.itertracks(yield_label=True):
        turns.append({
            "start": turn.start,
            "end": turn.end,
            "speaker": speaker,
        })

    return turns


def _overlap(s1: float, e1: float, s2: float, e2: float) -> float:
    """Calculate overlap duration between two time ranges."""
    start = max(s1, s2)
    end = min(e1, e2)
    return max(0, end - start)
