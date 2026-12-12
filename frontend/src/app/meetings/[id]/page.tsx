'use client';
import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import api, { getAuthToken } from '@/lib/api';
import {
  Trash2,
  Send,
  Loader2,
  Sparkles,
  MessageSquare,
  Mic,
  Square,
  Pause,
  Play,
  Monitor,
  Radio,
  Users,
  CheckCircle2,
  Edit3,
  Check,
  X,
  Volume2,
  Download,
} from 'lucide-react';
import FormattedMessage from '@/components/FormattedMessage';

const PRESET_SPEAKERS = [
  { label: 'SPEAKER_00', name: 'Speaker 1' },
  { label: 'SPEAKER_01', name: 'Speaker 2' },
  { label: 'SPEAKER_02', name: 'Speaker 3' },
];

export default function MeetingDetail() {
  const params = useParams();
  const router = useRouter();
  const meetingId = params.id as string;

  const [currentUser, setCurrentUser] = useState<any>(null);
  const [meeting, setMeeting] = useState<any>(null);
  const [transcript, setTranscript] = useState<any[]>([]);
  const [summaries, setSummaries] = useState<any[]>([]);
  const [selectedSummaryIdx, setSelectedSummaryIdx] = useState(0);
  const [actions, setActions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'summary' | 'chat' | 'actions' | 'export'>('summary');

  const isReadOnly = currentUser?.role?.toLowerCase() === 'leader';

  // Upload audio/video
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Live Recording & Chunked Transcription State
  const [showLiveStudio, setShowLiveStudio] = useState(false);
  const [captureSource, setCaptureSource] = useState<'mic' | 'tab_mic' | 'tab'>('mic');
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [silenceWarning, setSilenceWarning] = useState(false);
  const [transcribingChunks, setTranscribingChunks] = useState(0);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [activeSpeakerLabel, setActiveSpeakerLabel] = useState('SPEAKER_00');
  const [activeSpeakerName, setActiveSpeakerName] = useState('Speaker 1');
  const [finalizingLive, setFinalizingLive] = useState(false);

  // Playback of uploaded or auto-generated recording
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loadingAudio, setLoadingAudio] = useState(false);

  // MediaRecorder & Stream refs
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const displayStreamRef = useRef<MediaStream | null>(null);
  const silentSecondsRef = useRef(0);
  const audioLevelRef = useRef(0);
  const chunkPeakLevelRef = useRef(0);
  const chunkActiveFramesRef = useRef(0);
  const masterRecorderRef = useRef<MediaRecorder | null>(null);
  const masterChunksRef = useRef<Blob[]>([]);
  const chunkRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mixCtxRef = useRef<AudioContext | null>(null);
  const recordingActiveRef = useRef(false);
  const pausedRef = useRef(false);
  const elapsedRef = useRef(0);
  const chunkStartOffsetRef = useRef(0);
  const chunkUploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const sessionBaselineSegmentsRef = useRef(0);
  const activeSpeakerRef = useRef({ label: 'SPEAKER_00', name: 'Speaker 1' });
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  // Inline segment speaker editor
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegSpeaker, setEditingSegSpeaker] = useState('');

  // Chat
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState<any[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Speaker mapping
  const [showSpeakerModal, setShowSpeakerModal] = useState(false);
  const [speakerMappings, setSpeakerMappings] = useState<Record<string, string>>({});

  useEffect(() => {
    activeSpeakerRef.current = { label: activeSpeakerLabel, name: activeSpeakerName };
  }, [activeSpeakerLabel, activeSpeakerName]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('live') === '1') {
        setShowLiveStudio(true);
      }
    }
  }, []);

  // Load chat messages from localStorage on mount / meetingId change
  useEffect(() => {
    if (meetingId) {
      try {
        const saved = localStorage.getItem(`civiclens_meeting_chat_${meetingId}`);
        setChatMessages(saved ? JSON.parse(saved) : []);
      } catch {
        setChatMessages([]);
      }
    }
  }, [meetingId]);

  useEffect(() => {
    if (activeTab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages, chatLoading, activeTab]);

  useEffect(() => {
    if (isRecording && transcript.length > 0) {
      transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [transcript.length, isRecording]);

  // Clean up media resources on unmount
  useEffect(() => {
    return () => {
      cleanupLiveResources();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, []);

  // Load available microphone devices when Live Studio opens
  useEffect(() => {
    if (!showLiveStudio || typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then(devices => {
        const mics = devices.filter(d => d.kind === 'audioinput');
        setMicDevices(mics);
        if (mics.length > 0 && !selectedMicId) {
          setSelectedMicId(mics[0].deviceId);
        }
      })
      .catch(() => {});
  }, [showLiveStudio]);

  const handleLoadAudioRecording = async (silent: boolean = false) => {
    setLoadingAudio(true);
    try {
      const blob = await api.fetchMeetingAudio(meetingId);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      const url = URL.createObjectURL(blob);
      setAudioUrl(url);
    } catch (err: any) {
      if (!silent) {
        alert(err.message || 'Could not load audio recording');
      }
    } finally {
      setLoadingAudio(false);
    }
  };

  const cleanupLiveResources = () => {
    recordingActiveRef.current = false;
    pausedRef.current = false;
    if (chunkIntervalRef.current) clearInterval(chunkIntervalRef.current);
    if (elapsedIntervalRef.current) clearInterval(elapsedIntervalRef.current);
    if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
    chunkIntervalRef.current = null;
    elapsedIntervalRef.current = null;
    levelRafRef.current = null;

    try {
      if (chunkRecorderRef.current && chunkRecorderRef.current.state !== 'inactive') {
        chunkRecorderRef.current.stop();
      }
    } catch {}
    try {
      if (masterRecorderRef.current && masterRecorderRef.current.state !== 'inactive') {
        masterRecorderRef.current.stop();
      }
    } catch {}
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(t => t.stop());
      mediaStreamRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(t => t.stop());
      micStreamRef.current = null;
    }
    if (displayStreamRef.current) {
      displayStreamRef.current.getTracks().forEach(t => t.stop());
      displayStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mixCtxRef.current) {
      mixCtxRef.current.close().catch(() => {});
      mixCtxRef.current = null;
    }
  };

  const updateChatMessagesAndStore = (newMsgs: any[]) => {
    setChatMessages(newMsgs);
    if (meetingId) {
      try {
        localStorage.setItem(`civiclens_meeting_chat_${meetingId}`, JSON.stringify(newMsgs));
      } catch (e) {
        console.error('Failed to save meeting chat to localStorage:', e);
      }
    }
  };

  const handleClearChat = () => {
    if (chatMessages.length === 0) return;
    if (confirm('Clear chat conversation history for this meeting?')) {
      setChatMessages([]);
      localStorage.removeItem(`civiclens_meeting_chat_${meetingId}`);
    }
  };

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    api.getProfile().then(setCurrentUser).catch(() => {});
    loadMeetingData();
  }, [meetingId, router]);

  const loadMeetingData = async () => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    setLoading(true);
    try {
      const [meetingData, transcriptData, summaryData, actionData] = await Promise.all([
        api.getMeeting(meetingId),
        api.getTranscript(meetingId).catch(() => []),
        api.getSummaries(meetingId).catch(() => []),
        api.getActions(meetingId).catch(() => []),
      ]);
      setMeeting(meetingData);
      setTranscript(transcriptData);
      setSummaries(summaryData);
      setSelectedSummaryIdx(0);
      setActions(actionData);

      const speakers = new Set(transcriptData.map((s: any) => s.speaker_label).filter(Boolean));
      const existing: Record<string, string> = {};
      speakers.forEach((s: any) => {
        existing[s] = '';
      });
      setSpeakerMappings(existing);

      // Automatically fetch recording stream for playback if audio exists
      if (meetingData?.original_filename) {
        handleLoadAudioRecording(true);
      } else if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
        setAudioUrl(null);
      }
    } catch (e: any) {
      if (e?.status === 401) {
        router.replace('/login');
        return;
      }
      console.error('Failed to load meeting:', e);
    } finally {
      setLoading(false);
    }
  };

  const getSupportedMimeType = () => {
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    for (const mime of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return '';
  };

  const acquireMicStream = async (): Promise<MediaStream> => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId
          ? { deviceId: { exact: selectedMicId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
        });
      } catch {
        return await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    }
  };

  const launchSegmentRecorder = (stream: MediaStream, mimeType: string) => {
    if (!recordingActiveRef.current || pausedRef.current) return;
    try {
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const localParts: Blob[] = [];
      const offsetForThisChunk = elapsedRef.current;
      chunkStartOffsetRef.current = offsetForThisChunk;
      chunkPeakLevelRef.current = 0;
      chunkActiveFramesRef.current = 0;

      rec.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          localParts.push(ev.data);
        }
      };

      rec.onstop = () => {
        if (localParts.length === 0) return;
        const chunkBlob = new Blob(localParts, { type: mimeType || 'audio/webm' });
        if (chunkBlob.size < 1024) return;

        // Only skip literal digital-zero flatline chunks; quiet speech goes to Whisper + backend hallucination filter
        if (chunkPeakLevelRef.current === 0 && chunkActiveFramesRef.current === 0) {
          return;
        }

        const { name: spkName, label: spkLabel } = activeSpeakerRef.current;
        setTranscribingChunks(c => c + 1);

        // Serialize chunk uploads so earlier speech never lands after later chunks
        chunkUploadQueueRef.current = chunkUploadQueueRef.current
          .then(async () => {
            try {
              const added = await api.uploadLiveAudioChunk(meetingId, chunkBlob, offsetForThisChunk, spkName, spkLabel);
              if (added && added.length > 0) {
                setTranscript(prev => {
                  const seen = new Set(prev.map(p => p.id));
                  const fresh = added.filter(a => !seen.has(a.id));
                  const merged = [...prev, ...fresh].sort(
                    (a: any, b: any) =>
                      (Number(a.timestamp_start ?? 0) - Number(b.timestamp_start ?? 0)) ||
                      (Number(a.segment_index ?? 0) - Number(b.segment_index ?? 0))
                  );
                  const speakerLabels = new Set(merged.map((s: any) => s.speaker_label).filter(Boolean));
                  setSpeakerMappings(curr => {
                    const copy = { ...curr };
                    speakerLabels.forEach((lbl: any) => {
                      if (!(lbl in copy)) copy[lbl] = '';
                    });
                    return copy;
                  });
                  return merged;
                });
              }
            } catch (err: any) {
              console.warn('Live chunk transcription warning:', err);
              setLiveError(err.message || 'Chunk transcription error — continuing capture');
            } finally {
              setTranscribingChunks(c => Math.max(0, c - 1));
            }
          })
          .catch(() => {
            setTranscribingChunks(c => Math.max(0, c - 1));
          });
      };

      chunkRecorderRef.current = rec;
      rec.start();
    } catch (err: any) {
      console.error('Failed to start live segment recorder:', err);
    }
  };

  const calcRmsLevel = (analyser: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number => {
    analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const centered = (buf[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / buf.length);
    if (rms < 0.0005) return 0;
    return Math.min(100, Math.round(Math.pow(rms, 0.55) * 280));
  };

  const refreshMicDeviceList = async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter(d => d.kind === 'audioinput');
      setMicDevices(mics);
    } catch {}
  };

  const handleStartLiveRecording = async () => {
    setLiveError(null);
    setCaptureNotice(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      setLiveError('Browser MediaDevices API is unavailable. Please use localhost or HTTPS.');
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      audioCtxRef.current = ctx;

      // Silent 0-gain sink keeps Chromium Web Audio clock actively pulling frames at 48kHz
      const silentSink = ctx.createGain();
      silentSink.gain.value = 0;
      silentSink.connect(ctx.destination);

      let rawStream: MediaStream;
      let micAnalyser: AnalyserNode | null = null;
      let tabAnalyser: AnalyserNode | null = null;

      if (captureSource === 'tab' || captureSource === 'tab_mic') {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          selfBrowserSurface: 'exclude',
          systemAudio: 'include',
          surfaceSwitching: 'include',
        } as any);
        const audioTracks = displayStream.getAudioTracks();
        if (audioTracks.length === 0) {
          displayStream.getTracks().forEach(t => t.stop());
          throw new Error(
            'No audio track detected from shared tab/screen. In Chrome/Edge, select a Chrome Tab playing audio and make sure "Also share tab audio" is checked.'
          );
        }
        displayStreamRef.current = displayStream;

        const primaryTrack = displayStream.getVideoTracks()[0] || audioTracks[0];
        if (primaryTrack) {
          primaryTrack.onended = () => {
            if (recordingActiveRef.current) {
              handleStopLiveRecording();
            }
          };
        }

        const tabOnlyStream = new MediaStream(audioTracks);

        if (captureSource === 'tab_mic') {
          try {
            const micStream = await acquireMicStream();
            micStreamRef.current = micStream;
            await refreshMicDeviceList();

            const destination = ctx.createMediaStreamDestination();
            const tabSource = ctx.createMediaStreamSource(tabOnlyStream);
            const micSource = ctx.createMediaStreamSource(micStream);

            tabAnalyser = ctx.createAnalyser();
            tabAnalyser.fftSize = 1024;
            micAnalyser = ctx.createAnalyser();
            micAnalyser.fftSize = 1024;

            tabSource.connect(tabAnalyser);
            tabSource.connect(destination);
            tabSource.connect(silentSink);

            micSource.connect(micAnalyser);
            micSource.connect(destination);
            micSource.connect(silentSink);

            rawStream = destination.stream;
            const micLabel = micStream.getAudioTracks()[0]?.label || 'Microphone';
            setCaptureNotice(`Capturing Tab Audio + ${micLabel}`);
          } catch {
            tabAnalyser = ctx.createAnalyser();
            tabAnalyser.fftSize = 1024;
            const tabSource = ctx.createMediaStreamSource(tabOnlyStream);
            tabSource.connect(tabAnalyser);
            tabSource.connect(silentSink);
            rawStream = tabOnlyStream;
            setCaptureNotice('Microphone unavailable — capturing Meeting Tab Audio only');
          }
        } else {
          tabAnalyser = ctx.createAnalyser();
          tabAnalyser.fftSize = 1024;
          const tabSource = ctx.createMediaStreamSource(tabOnlyStream);
          tabSource.connect(tabAnalyser);
          tabSource.connect(silentSink);
          rawStream = tabOnlyStream;
          setCaptureNotice('Capturing Tab Audio Only');
        }
      } else {
        const micStream = await acquireMicStream();
        micStreamRef.current = micStream;
        await refreshMicDeviceList();
        rawStream = micStream;

        micAnalyser = ctx.createAnalyser();
        micAnalyser.fftSize = 1024;
        const micSource = ctx.createMediaStreamSource(micStream);
        micSource.connect(micAnalyser);
        micSource.connect(silentSink);

        const micLabel = micStream.getAudioTracks()[0]?.label || 'Microphone';
        setCaptureNotice(`Capturing Microphone: ${micLabel}`);
      }

      mediaStreamRef.current = rawStream;

      // Setup single-context RMS level monitor (avoids Chromium dual-AudioContext silence bug)
      const micBuf = micAnalyser ? new Uint8Array(micAnalyser.fftSize) : null;
      const tabBuf = tabAnalyser ? new Uint8Array(tabAnalyser.fftSize) : null;
      const updateMeter = () => {
        if (!recordingActiveRef.current) return;
        const micLvl = micAnalyser && micBuf ? calcRmsLevel(micAnalyser, micBuf) : 0;
        const tabLvl = tabAnalyser && tabBuf ? calcRmsLevel(tabAnalyser, tabBuf) : 0;
        const level = Math.max(micLvl, tabLvl);

        audioLevelRef.current = level;
        if (level > chunkPeakLevelRef.current) {
          chunkPeakLevelRef.current = level;
        }
        if (level >= 1) {
          chunkActiveFramesRef.current += 1;
          silentSecondsRef.current = 0;
          setSilenceWarning(false);
        }
        setAudioLevel(level);
        levelRafRef.current = requestAnimationFrame(updateMeter);
      };

      // Reset stale hallucination-only transcripts automatically on new recording
      const hasOnlyPhantomSegments =
        transcript.length > 0 &&
        transcript.every(s =>
          ['you', 'you.', 'thank you', 'thank you.', 'thanks for watching', '...'].includes(
            (s.text || '').trim().toLowerCase()
          )
        );
      const shouldReset = hasOnlyPhantomSegments;
      if (shouldReset) {
        setTranscript([]);
      }
      sessionBaselineSegmentsRef.current = shouldReset ? 0 : transcript.length;
      chunkUploadQueueRef.current = Promise.resolve();

      await api.startLiveRecording(meetingId, shouldReset);
      setMeeting((m: any) => (m ? { ...m, status: 'recording' } : m));

      const mimeType = getSupportedMimeType();
      masterChunksRef.current = [];
      const masterRec = mimeType ? new MediaRecorder(rawStream, { mimeType }) : new MediaRecorder(rawStream);
      masterRec.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) masterChunksRef.current.push(ev.data);
      };
      masterRecorderRef.current = masterRec;
      masterRec.start(1000);

      recordingActiveRef.current = true;
      pausedRef.current = false;
      silentSecondsRef.current = 0;
      audioLevelRef.current = 0;
      chunkPeakLevelRef.current = 0;
      chunkActiveFramesRef.current = 0;
      setSilenceWarning(false);
      setIsRecording(true);
      setIsPaused(false);
      setElapsedSeconds(0);
      elapsedRef.current = 0;
      levelRafRef.current = requestAnimationFrame(updateMeter);

      // Elapsed timer + silence monitor
      elapsedIntervalRef.current = setInterval(() => {
        if (!pausedRef.current && recordingActiveRef.current) {
          elapsedRef.current += 1;
          setElapsedSeconds(elapsedRef.current);
          if (audioLevelRef.current < 1) {
            silentSecondsRef.current += 1;
            if (silentSecondsRef.current >= 5) {
              setSilenceWarning(true);
            }
          }
        }
      }, 1000);

      // Start initial chunk & rotate every 8.5s so every chunk has a valid WebM container header and fuller sentences
      launchSegmentRecorder(rawStream, mimeType);
      chunkIntervalRef.current = setInterval(() => {
        if (!recordingActiveRef.current || pausedRef.current) return;
        const curr = chunkRecorderRef.current;
        if (curr && curr.state === 'recording') {
          curr.stop();
        }
        launchSegmentRecorder(rawStream, mimeType);
      }, 8500);
    } catch (err: any) {
      cleanupLiveResources();
      setIsRecording(false);
      const msg = err?.message || 'Could not start audio source.';
      if (captureSource === 'mic' && (msg.toLowerCase().includes('audio source') || err?.name === 'NotReadableError' || err?.name === 'NotFoundError')) {
        setLiveError(
          `${msg} — On Windows, check that a microphone is plugged in/unmuted and Windows Privacy allows browser microphone access (or close apps holding exclusive mic control). You can also switch to Tab / Online Meeting Audio to capture Zoom/Meet without a hardware mic.`
        );
      } else {
        setLiveError(msg);
      }
    }
  };

  const handleTogglePauseLive = () => {
    if (!recordingActiveRef.current) return;
    const nextPaused = !pausedRef.current;
    pausedRef.current = nextPaused;
    setIsPaused(nextPaused);

    if (nextPaused) {
      if (chunkRecorderRef.current && chunkRecorderRef.current.state === 'recording') {
        chunkRecorderRef.current.stop();
      }
      if (masterRecorderRef.current && masterRecorderRef.current.state === 'recording') {
        masterRecorderRef.current.pause();
      }
      setAudioLevel(0);
    } else {
      if (masterRecorderRef.current && masterRecorderRef.current.state === 'paused') {
        masterRecorderRef.current.resume();
      }
      if (mediaStreamRef.current) {
        launchSegmentRecorder(mediaStreamRef.current, getSupportedMimeType());
      }
    }
  };

  const handleStopLiveRecording = async () => {
    if (!recordingActiveRef.current) return;
    setFinalizingLive(true);
    recordingActiveRef.current = false;
    pausedRef.current = false;
    setIsRecording(false);
    setIsPaused(false);
    setAudioLevel(0);

    if (chunkIntervalRef.current) clearInterval(chunkIntervalRef.current);
    if (elapsedIntervalRef.current) clearInterval(elapsedIntervalRef.current);
    if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);

    // Stop final chunk recorder & allow its onstop upload to fire
    const stopChunkPromise = new Promise<void>(resolve => {
      const rec = chunkRecorderRef.current;
      if (rec && rec.state === 'recording') {
        const prevOnStop = rec.onstop;
        rec.onstop = async (ev: Event) => {
          if (typeof prevOnStop === 'function') await (prevOnStop as any).call(rec, ev);
          resolve();
        };
        rec.stop();
      } else {
        resolve();
      }
    });

    // Stop master recorder to collect full .webm file
    const stopMasterPromise = new Promise<Blob | null>(resolve => {
      const mRec = masterRecorderRef.current;
      if (mRec && mRec.state !== 'inactive') {
        mRec.onstop = () => {
          const blob = masterChunksRef.current.length
            ? new Blob(masterChunksRef.current, { type: mRec.mimeType || 'audio/webm' })
            : null;
          resolve(blob);
        };
        mRec.stop();
      } else {
        resolve(null);
      }
    });

    try {
      const [, masterBlob] = await Promise.all([stopChunkPromise, stopMasterPromise]);
      // Drain any pending sequential chunk uploads before authoritative master finalization
      await chunkUploadQueueRef.current;
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(t => t.stop());
        mediaStreamRef.current = null;
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach(t => t.stop());
        micStreamRef.current = null;
      }
      if (displayStreamRef.current) {
        displayStreamRef.current.getTracks().forEach(t => t.stop());
        displayStreamRef.current = null;
      }
      setSilenceWarning(false);
      setCaptureNotice(null);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      if (mixCtxRef.current) {
        mixCtxRef.current.close().catch(() => {});
        mixCtxRef.current = null;
      }

      const stopResult = await api.stopLiveRecording(
        meetingId,
        masterBlob,
        elapsedRef.current,
        sessionBaselineSegmentsRef.current
      );
      await loadMeetingData();

      // Auto-generate structured Minutes of Meeting & Action Items right after live capture finishes
      if ((stopResult?.segments_count ?? 0) > 0) {
        await handleSummarize('detailed', meeting?.language || 'en');
      }
    } catch (err: any) {
      setLiveError(err.message || 'Failed to finalize live recording.');
    } finally {
      setFinalizingLive(false);
    }
  };

  const handleSaveSegmentSpeaker = async (segId: string) => {
    if (!editingSegSpeaker.trim()) {
      setEditingSegId(null);
      return;
    }
    try {
      const updated = await api.updateSegmentSpeaker(meetingId, segId, editingSegSpeaker.trim());
      setTranscript(prev => prev.map(s => (s.id === segId ? updated : s)));
      setEditingSegId(null);
    } catch (err: any) {
      alert(err.message || 'Failed to update speaker');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      await api.uploadAudio(meetingId, file);
      await loadMeetingData();
    } catch (err: any) {
      alert(err.message);
    }
    setUploading(false);
  };

  const handleTranscribe = async () => {
    try {
      await api.transcribe(meetingId);
      const poll = setInterval(async () => {
        const m = await api.getMeeting(meetingId);
        setMeeting(m);
        if (!['transcribing', 'summarizing'].includes(m.status)) {
          clearInterval(poll);
          loadMeetingData();
        }
      }, 3000);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleSummarize = async (type: string = 'detailed', langOverride?: string) => {
    if (meeting?.status === 'summarizing') return;
    try {
      const targetLang = langOverride || meeting?.language || 'en';
      await api.summarize(meetingId, type, targetLang);
      setMeeting((m: any) => (m ? { ...m, status: 'summarizing' } : m));
      const poll = setInterval(async () => {
        const m = await api.getMeeting(meetingId);
        setMeeting(m);
        if (!['summarizing'].includes(m.status)) {
          clearInterval(poll);
          loadMeetingData();
        }
      }, 2500);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleFinalizeSummary = async (summaryId: string) => {
    try {
      await api.editSummary(meetingId, summaryId, { is_finalized: true });
      await loadMeetingData();
    } catch (err: any) {
      alert(err.message || 'Failed to finalize summary');
    }
  };

  const handleChat = async (e?: React.FormEvent, customPrompt?: string) => {
    if (e) e.preventDefault();
    const query = customPrompt || chatInput;
    if (!query.trim() || chatLoading) return;

    setChatInput('');
    const userMsg = { role: 'user', content: query };
    const updatedWithUser = [...chatMessages, userMsg];
    updateChatMessagesAndStore(updatedWithUser);
    setChatLoading(true);

    try {
      const res = await api.chat(meetingId, query, meeting?.language || 'en');
      const assistantMsg = {
        role: 'assistant',
        content: res.answer,
        sources: res.sources,
      };
      updateChatMessagesAndStore([...updatedWithUser, assistantMsg]);
    } catch (err: any) {
      const errorMsg = { role: 'assistant', content: `Error: ${err.message}` };
      updateChatMessagesAndStore([...updatedWithUser, errorMsg]);
    } finally {
      setChatLoading(false);
    }
  };

  const handleSpeakerMap = async () => {
    const validMappings: Record<string, string> = {};
    Object.entries(speakerMappings).forEach(([label, name]) => {
      if (name.trim()) validMappings[label] = name.trim();
    });
    if (Object.keys(validMappings).length === 0) return;
    try {
      await api.mapSpeakers(meetingId, validMappings);
      setShowSpeakerModal(false);
      loadMeetingData();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleExport = async (format: string) => {
    try {
      const data = await api.exportMeeting(meetingId, format);
      if (data instanceof Blob) {
        const url = URL.createObjectURL(data);
        const a = document.createElement('a');
        a.href = url;
        a.download = `meeting_${meetingId.slice(0, 8)}.${format === 'text' ? 'txt' : format}`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `meeting_${meetingId.slice(0, 8)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleActionStatusUpdate = async (actionId: string, newStatus: string) => {
    try {
      await api.updateAction(actionId, { status: newStatus });
      loadMeetingData();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const formatTimestamp = (seconds: number) => {
    if (!seconds && seconds !== 0) return '';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const speakerColors: Record<string, string> = {};
  const colors = ['#8b5cf6', '#0d9488', '#f59e0b', '#f43f5e', '#3b82f6', '#10b981', '#ec4899', '#06b6d4'];
  const uniqueSpeakers = [...new Set(transcript.map(s => s.speaker))];
  uniqueSpeakers.forEach((s, i) => {
    speakerColors[s] = colors[i % colors.length];
  });

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="skeleton" style={{ width: 200, height: 30, borderRadius: 8 }} />
      </div>
    );
  }

  if (!meeting) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <p>Meeting not found</p>
      </div>
    );
  }

  const currentSummary = summaries[selectedSummaryIdx] || summaries[0];

  return (
    <div style={{ minHeight: '100vh' }}>
      {/* Header */}
      <header style={{
        background: 'rgba(10, 22, 40, 0.85)',
        backdropFilter: 'blur(20px)',
        borderBottom: '1px solid rgba(212, 168, 67, 0.1)',
        padding: '12px 32px',
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        flexWrap: 'wrap',
      }}>
        <button onClick={() => router.push('/meetings')} className="btn-icon" style={{ fontSize: 20 }}>
          ←
        </button>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ fontSize: 16, fontWeight: 700, color: '#f0d078', margin: 0 }}>{meeting.title}</h1>
          <div style={{ display: 'flex', gap: 12, fontSize: 12, color: '#94a3b8', marginTop: 2, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>📅 {new Date(meeting.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
            {meeting.venue && <span>📍 {meeting.venue}</span>}
            {meeting.platform && <span>💻 {meeting.platform}</span>}
            <span className={`badge badge-${meeting.status}`} style={{ fontSize: 10 }}>{meeting.status}</span>
          </div>
        </div>

        {/* Action buttons */}
        {!isReadOnly && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              className={showLiveStudio || isRecording ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setShowLiveStudio(s => !s)}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
            >
              <Radio size={15} color={isRecording ? '#f43f5e' : undefined} />
              {isRecording ? `Live Recording (${formatTimer(elapsedSeconds)})` : 'Live Audio Capture'}
            </button>

            {!meeting.original_filename && !isRecording && (
              <>
                <input ref={fileInputRef} type="file" accept="audio/*,video/*" onChange={handleFileUpload} style={{ display: 'none' }} />
                <button className="btn-secondary" onClick={() => fileInputRef.current?.click()} disabled={uploading} style={{ fontSize: 12.5 }}>
                  {uploading ? '⏳ Uploading...' : '📁 Upload Audio/Video'}
                </button>
              </>
            )}

            {(meeting.status === 'uploaded' || (meeting.original_filename && transcript.length === 0)) && !isRecording && (
              <button className="btn-primary" onClick={handleTranscribe} style={{ fontSize: 12.5 }}>
                🎙️ Transcribe Recording
              </button>
            )}

            {transcript.length > 0 && !isRecording && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn-primary" onClick={() => handleSummarize('detailed')} style={{ fontSize: 12.5 }}>
                  📝 Summarize
                </button>
                <button className="btn-secondary" onClick={() => handleSummarize('executive')} style={{ fontSize: 12.5 }}>
                  📋 Executive
                </button>
                <button className="btn-secondary" onClick={() => handleSummarize('verbatim')} style={{ fontSize: 12.5 }}>
                  💬 Verbatim
                </button>
              </div>
            )}

            {transcript.length > 0 && (
              <button className="btn-secondary" onClick={() => setShowSpeakerModal(true)} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                <Users size={14} /> Map Speakers
              </button>
            )}
          </div>
        )}
      </header>

      {/* Live Audio Recording & Chunked Transcription Studio */}
      {showLiveStudio && !isReadOnly && (
        <div style={{
          background: isRecording ? 'rgba(244, 63, 94, 0.08)' : 'rgba(15, 23, 42, 0.85)',
          borderBottom: `1px solid ${isRecording ? 'rgba(244, 63, 94, 0.35)' : 'rgba(212, 168, 67, 0.2)'}`,
          padding: '14px 32px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{
                width: 10, height: 10, borderRadius: '50%',
                background: isRecording && !isPaused ? '#f43f5e' : isPaused ? '#f59e0b' : '#64748b',
                boxShadow: isRecording && !isPaused ? '0 0 10px #f43f5e' : 'none',
                display: 'inline-block',
              }} />
              <span style={{ fontSize: 13, fontWeight: 700, color: '#f1f5f9' }}>
                {isRecording ? (isPaused ? 'PAUSED' : 'LIVE TRANSCRIPTION') : finalizingLive ? 'FINALIZING...' : 'Live Studio Ready'}
              </span>
              {isRecording && (
                <span style={{ fontSize: 13, fontFamily: 'monospace', color: '#f0d078', fontWeight: 700 }}>
                  {formatTimer(elapsedSeconds)}
                </span>
              )}
            </div>

            {/* Source Selector (Mic vs Tab + Mic vs Tab Audio Only) */}
            {!isRecording && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: 2, border: '1px solid rgba(255,255,255,0.08)' }}>
                  <button
                    type="button"
                    onClick={() => { setCaptureSource('mic'); setLiveError(null); setCaptureNotice(null); }}
                    style={{
                      border: 'none', padding: '5px 10px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: 5,
                      background: captureSource === 'mic' ? 'rgba(212,168,67,0.2)' : 'transparent',
                      color: captureSource === 'mic' ? '#f0d078' : '#94a3b8',
                    }}
                    title="Record directly from your microphone (no Zoom/Meet required)"
                  >
                    <Mic size={13} /> Microphone
                  </button>
                  <button
                    type="button"
                    onClick={() => { setCaptureSource('tab_mic'); setLiveError(null); setCaptureNotice(null); }}
                    style={{
                      border: 'none', padding: '5px 10px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: 5,
                      background: captureSource === 'tab_mic' ? 'rgba(16,185,129,0.2)' : 'transparent',
                      color: captureSource === 'tab_mic' ? '#34d399' : '#94a3b8',
                    }}
                    title="Capture both an online meeting browser tab (Zoom/Meet/Teams) and your microphone"
                  >
                    <Monitor size={13} /> Tab + Mic (Meeting)
                  </button>
                  <button
                    type="button"
                    onClick={() => { setCaptureSource('tab'); setLiveError(null); setCaptureNotice(null); }}
                    style={{
                      border: 'none', padding: '5px 10px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', gap: 5,
                      background: captureSource === 'tab' ? 'rgba(56,189,248,0.2)' : 'transparent',
                      color: captureSource === 'tab' ? '#38bdf8' : '#94a3b8',
                    }}
                    title="Capture audio only from another browser tab (e.g. YouTube, Meet playback)"
                  >
                    <Volume2 size={13} /> Tab Audio Only
                  </button>
                </div>

                {(captureSource === 'mic' || captureSource === 'tab_mic') && micDevices.length > 0 && (
                  <select
                    value={selectedMicId}
                    onChange={e => setSelectedMicId(e.target.value)}
                    style={{
                      maxWidth: 200, fontSize: 11.5, padding: '5px 8px', borderRadius: 6,
                      background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                      color: '#cbd5e1', outline: 'none',
                    }}
                    title="Select input microphone device"
                  >
                    {micDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId} style={{ background: '#0a1628' }}>
                        {d.label || `Microphone ${i + 1}`}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {/* Active Speaker Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: '#94a3b8' }}>Active Speaker:</span>
              <select
                value={activeSpeakerLabel}
                onChange={e => {
                  const found = PRESET_SPEAKERS.find(p => p.label === e.target.value);
                  setActiveSpeakerLabel(e.target.value);
                  if (found) setActiveSpeakerName(found.name);
                }}
                style={{
                  fontSize: 11.5, padding: '4px 8px', borderRadius: 6,
                  background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                  color: '#f1f5f9', outline: 'none',
                }}
              >
                {PRESET_SPEAKERS.map(p => (
                  <option key={p.label} value={p.label} style={{ background: '#0a1628' }}>{p.name}</option>
                ))}
              </select>
              <input
                value={activeSpeakerName}
                onChange={e => setActiveSpeakerName(e.target.value)}
                placeholder="Speaker name"
                style={{
                  width: 120, fontSize: 11.5, padding: '4px 8px', borderRadius: 6,
                  background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                  color: '#f0d078', outline: 'none',
                }}
              />
            </div>

            {/* Live Audio Meter */}
            {isRecording && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ width: 90, height: 6, borderRadius: 3, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                  <div style={{
                    height: '100%',
                    width: `${audioLevel}%`,
                    background: audioLevel > 75 ? '#f43f5e' : '#10b981',
                    transition: 'width 0.1s ease',
                  }} />
                </div>
                {transcribingChunks > 0 && (
                  <span style={{ fontSize: 11, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} /> Whisper chunking...
                  </span>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {!isRecording ? (
              <button
                className="btn-primary"
                onClick={handleStartLiveRecording}
                disabled={finalizingLive}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '7px 16px' }}
              >
                <Mic size={14} /> Start Live Capture
              </button>
            ) : (
              <>
                <button
                  className="btn-secondary"
                  onClick={handleTogglePauseLive}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '7px 14px' }}
                >
                  {isPaused ? <><Play size={13} /> Resume</> : <><Pause size={13} /> Pause</>}
                </button>
                <button
                  onClick={handleStopLiveRecording}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '7px 16px',
                    borderRadius: 8, background: '#f43f5e', border: 'none', color: '#fff', fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  <Square size={13} fill="currentColor" /> Stop & Finalize
                </button>
              </>
            )}
          </div>

          {(captureSource === 'tab' || captureSource === 'tab_mic') && !isRecording && (
            <div style={{ width: '100%', fontSize: 11.5, color: '#94a3b8', paddingTop: 2 }}>
              ℹ️ Tip: Click <strong>Start Live Capture</strong>, choose the <strong>Chrome Tab</strong> playing your meeting/audio (Zoom, Google Meet, YouTube), and keep <strong>&ldquo;Also share tab audio&rdquo;</strong> checked. For live in-person speech without another app, switch to <strong>Microphone</strong>.
            </div>
          )}

          {captureNotice && isRecording && (
            <div style={{ width: '100%', fontSize: 11.5, color: '#34d399', paddingTop: 2 }}>
              ✓ {captureNotice}
            </div>
          )}

          {silenceWarning && isRecording && !isPaused && (
            <div style={{ width: '100%', fontSize: 12, color: '#fbbf24', paddingTop: 4 }}>
              ⚠️ No audio signal detected — verify your microphone is unmuted/active or that the shared meeting tab is actively playing sound. Silent intervals are skipped automatically to prevent phantom text.
            </div>
          )}

          {liveError && (
            <div style={{ width: '100%', fontSize: 12, color: '#fb7185', paddingTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <span>⚠️ {liveError}</span>
              {captureSource === 'mic' && !isRecording && (
                <button
                  type="button"
                  onClick={() => { setCaptureSource('tab'); setLiveError(null); }}
                  style={{
                    fontSize: 11.5, padding: '4px 10px', borderRadius: 6,
                    background: 'rgba(56,189,248,0.15)', border: '1px solid rgba(56,189,248,0.35)',
                    color: '#38bdf8', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap',
                  }}
                >
                  Switch to Tab / Meeting Audio
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Batch Processing indicator */}
      {['transcribing', 'summarizing'].includes(meeting.status) && (
        <div style={{
          background: 'rgba(59, 130, 246, 0.1)', borderBottom: '1px solid rgba(59, 130, 246, 0.2)',
          padding: '10px 32px', display: 'flex', alignItems: 'center', gap: 12,
          animation: 'pulse-badge 2s infinite',
        }}>
          <span style={{ fontSize: 20 }}>⚙️</span>
          <span style={{ color: '#60a5fa', fontSize: 14 }}>
            {meeting.status === 'transcribing' ? 'Transcribing audio with Whisper & identifying speakers...' : 'Generating AI Minutes of Meeting, Decisions & Action Items...'}
          </span>
        </div>
      )}

      {/* Main content: Split view */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', height: 'calc(100vh - 80px)' }}>

        {/* LEFT: Transcript & Auto-Generated Recording */}
        <div style={{
          borderRight: '1px solid rgba(255,255,255,0.06)', overflowY: 'auto', padding: 24,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
            <h2 style={{ fontSize: 15, fontWeight: 600, color: '#94a3b8', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              🎙️ Transcript
              <span style={{ fontSize: 12, color: '#64748b' }}>({transcript.length} segments)</span>
              {isRecording && <span style={{ fontSize: 10.5, color: '#f43f5e', fontWeight: 700 }}>● LIVE</span>}
            </h2>

            {meeting.original_filename && !isRecording && (
              <button
                type="button"
                onClick={() => handleLoadAudioRecording(false)}
                disabled={loadingAudio}
                className="btn-secondary"
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, padding: '4px 10px' }}
              >
                <Volume2 size={13} color="#38bdf8" />
                {loadingAudio ? 'Loading Audio...' : audioUrl ? 'Reload Recording' : 'Play Recording'}
              </button>
            )}
          </div>

          {audioUrl && (
            <div style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 10, background: 'rgba(56,189,248,0.06)', border: '1px solid rgba(56,189,248,0.2)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <audio controls src={audioUrl} style={{ flex: 1, height: 34, minWidth: 200 }} />
              <a
                href={audioUrl}
                download={meeting.original_filename || `meeting_${meetingId.slice(0, 8)}.webm`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#38bdf8', textDecoration: 'none', fontWeight: 600 }}
              >
                <Download size={13} /> Download
              </a>
            </div>
          )}

          {transcript.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#64748b' }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>🎧</div>
              <p>No transcript yet. Start Live Audio Capture or upload an audio recording to transcribe.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {transcript.map((seg) => (
                <div key={seg.id} className="animate-fade-in" style={{
                  padding: '10px 14px', borderRadius: 10,
                  background: 'rgba(255,255,255,0.02)',
                  borderLeft: `3px solid ${speakerColors[seg.speaker] || '#64748b'}`,
                  transition: 'background 0.2s',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    {editingSegId === seg.id ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          value={editingSegSpeaker}
                          onChange={e => setEditingSegSpeaker(e.target.value)}
                          style={{
                            fontSize: 11.5, padding: '2px 8px', borderRadius: 6,
                            background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(240,208,120,0.4)',
                            color: '#f1f5f9', outline: 'none', width: 150,
                          }}
                          autoFocus
                        />
                        <button onClick={() => handleSaveSegmentSpeaker(seg.id)} style={{ background: 'transparent', border: 'none', color: '#10b981', cursor: 'pointer', padding: 2 }} title="Save speaker">
                          <Check size={13} />
                        </button>
                        <button onClick={() => setEditingSegId(null)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: 2 }} title="Cancel">
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: speakerColors[seg.speaker] || '#94a3b8' }}>
                          {seg.speaker}
                        </span>
                        {!isReadOnly && (
                          <button
                            onClick={() => { setEditingSegId(seg.id); setEditingSegSpeaker(seg.speaker); }}
                            style={{ background: 'transparent', border: 'none', color: '#475569', cursor: 'pointer', padding: 2, display: 'flex' }}
                            title="Edit speaker identity"
                          >
                            <Edit3 size={11} />
                          </button>
                        )}
                      </div>
                    )}
                    <span style={{ fontSize: 11, color: '#475569' }}>
                      {formatTimestamp(seg.timestamp_start)} - {formatTimestamp(seg.timestamp_end)}
                    </span>
                  </div>
                  <p style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.6, margin: 0 }}>{seg.text}</p>
                </div>
              ))}
              <div ref={transcriptEndRef} />
            </div>
          )}
        </div>

        {/* RIGHT: Summary / Chat / Actions / Export */}
        <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
          <div style={{
            display: 'flex', gap: 0, borderBottom: '1px solid rgba(255,255,255,0.06)',
            padding: '0 24px', position: 'sticky', top: 0,
            background: 'rgba(10, 22, 40, 0.95)', backdropFilter: 'blur(12px)', zIndex: 10,
          }}>
            {[
              { key: 'summary', icon: '📝', label: 'Summary & MoM' },
              { key: 'chat', icon: '💬', label: 'Ask AI' },
              { key: 'actions', icon: '📌', label: `Actions (${actions.length})` },
              { key: 'export', icon: '📤', label: 'Export MoM' },
            ].map(tab => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key as any)}
                style={{
                  padding: '14px 20px', fontSize: 13, fontWeight: 500,
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: activeTab === tab.key ? '#f0d078' : '#64748b',
                  borderBottom: activeTab === tab.key ? '2px solid #d4a843' : '2px solid transparent',
                  display: 'flex', alignItems: 'center', gap: 6, transition: 'all 0.2s',
                }}
              >
                {tab.icon} {tab.label}
              </button>
            ))}
          </div>

          <div style={{ padding: 24, flex: 1 }}>
            {/* Summary Tab */}
            {activeTab === 'summary' && (
              <div className="animate-fade-in">
                {currentSummary ? (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        {summaries.map((s, idx) => (
                          <button
                            key={s.id}
                            onClick={() => setSelectedSummaryIdx(idx)}
                            style={{
                              padding: '4px 12px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                              border: selectedSummaryIdx === idx ? '1px solid rgba(212,168,67,0.5)' : '1px solid rgba(255,255,255,0.08)',
                              background: selectedSummaryIdx === idx ? 'rgba(212,168,67,0.18)' : 'rgba(255,255,255,0.03)',
                              color: selectedSummaryIdx === idx ? '#f0d078' : '#94a3b8',
                              textTransform: 'uppercase',
                            }}
                          >
                            {s.summary_type}
                          </button>
                        ))}
                      </div>

                      {!isReadOnly && !currentSummary.is_finalized && (
                        <button
                          className="btn-secondary"
                          onClick={() => handleFinalizeSummary(currentSummary.id)}
                          style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, padding: '5px 12px', color: '#34d399', borderColor: 'rgba(16,185,129,0.3)' }}
                        >
                          <CheckCircle2 size={13} /> Finalize MoM
                        </button>
                      )}
                    </div>

                    <div className="glass-card" style={{ padding: 24 }}>
                      {currentSummary.summary_type === 'executive' && currentSummary.raw_text && (
                        <div style={{ marginBottom: 20, padding: 14, borderRadius: 10, background: 'rgba(212,168,67,0.08)', border: '1px solid rgba(212,168,67,0.2)' }}>
                          <h3 style={{ fontSize: 13.5, fontWeight: 700, color: '#f0d078', marginBottom: 8 }}>📋 Executive Digest</h3>
                          <p style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.7, margin: 0, whiteSpace: 'pre-wrap' }}>
                            {currentSummary.raw_text}
                          </p>
                        </div>
                      )}

                      {currentSummary.content?.agenda_items?.length > 0 && (
                        <div style={{ marginBottom: 20 }}>
                          <h3 style={{ fontSize: 14, fontWeight: 600, color: '#d4a843', marginBottom: 10 }}>🗂 Agenda Items</h3>
                          <ol style={{ paddingLeft: 20, fontSize: 13, color: '#e2e8f0', lineHeight: 1.8 }}>
                            {currentSummary.content.agenda_items.map((item: string, i: number) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ol>
                        </div>
                      )}

                      {currentSummary.content?.key_points?.length > 0 && (
                        <div style={{ marginBottom: 20 }}>
                          <h3 style={{ fontSize: 14, fontWeight: 600, color: '#d4a843', marginBottom: 10 }}>📝 Key Discussion Points</h3>
                          <ul style={{ paddingLeft: 20, fontSize: 13, color: '#e2e8f0', lineHeight: 1.8 }}>
                            {currentSummary.content.key_points.map((point: string, i: number) => (
                              <li key={i}>{point}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {currentSummary.content?.decisions?.length > 0 && (
                        <div style={{ marginBottom: 20 }}>
                          <h3 style={{ fontSize: 14, fontWeight: 600, color: '#10b981', marginBottom: 10 }}>✅ Decisions Taken</h3>
                          <ul style={{ paddingLeft: 20, fontSize: 13, color: '#e2e8f0', lineHeight: 1.8 }}>
                            {currentSummary.content.decisions.map((dec: string, i: number) => (
                              <li key={i}>{dec}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {currentSummary.content?.verbatim_highlights?.length > 0 && (
                        <div style={{ marginBottom: 20 }}>
                          <h3 style={{ fontSize: 14, fontWeight: 600, color: '#38bdf8', marginBottom: 10 }}>💬 Verbatim Highlights</h3>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {currentSummary.content.verbatim_highlights.map((v: any, i: number) => (
                              <div key={i} style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(56,189,248,0.06)', borderLeft: '3px solid #38bdf8' }}>
                                <div style={{ fontSize: 12, fontWeight: 700, color: '#38bdf8' }}>{v.speaker}</div>
                                <div style={{ fontSize: 13, color: '#f1f5f9', fontStyle: 'italic', margin: '4px 0' }}>&quot;{v.quote}&quot;</div>
                                {v.context && <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{v.context}</div>}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {currentSummary.content?.flagged_items?.length > 0 && (
                        <div style={{ marginBottom: 20 }}>
                          <h3 style={{ fontSize: 14, fontWeight: 600, color: '#f43f5e', marginBottom: 10 }}>⚠️ Flagged Items</h3>
                          <ul style={{ paddingLeft: 20, fontSize: 13, color: '#fb7185', lineHeight: 1.8 }}>
                            {currentSummary.content.flagged_items.map((item: string, i: number) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {currentSummary.content?.sentiment && (
                        <div style={{
                          display: 'flex', gap: 16, marginTop: 16, paddingTop: 16,
                          borderTop: '1px solid rgba(255,255,255,0.06)', fontSize: 13,
                        }}>
                          <span>📊 Tone: <strong style={{ color: '#d4a843' }}>{currentSummary.content.sentiment}</strong></span>
                          {currentSummary.is_finalized && <span style={{ color: '#10b981' }}>✅ Official MoM Finalized</span>}
                        </div>
                      )}

                      {!currentSummary.content?.key_points && currentSummary.raw_text && (
                        <pre style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
                          {currentSummary.raw_text}
                        </pre>
                      )}
                    </div>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: 40, color: '#64748b' }}>
                    <div style={{ fontSize: 48, marginBottom: 12 }}>📝</div>
                    <p>No summary generated yet.</p>
                    {transcript.length > 0 && !isReadOnly && (
                      <button className="btn-primary" onClick={() => handleSummarize('detailed')} style={{ marginTop: 16 }}>
                        Generate Minutes & Summary
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Chat Tab */}
            {activeTab === 'chat' && (
              <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 200px)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, paddingBottom: 10, borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#f0d078', fontWeight: 600 }}>
                    <MessageSquare size={16} />
                    <span>Ask Meeting Intelligence</span>
                  </div>
                  {chatMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearChat}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: 6,
                        background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)',
                        color: '#94a3b8', fontSize: 11, cursor: 'pointer', transition: 'all 0.2s',
                      }}
                    >
                      <Trash2 size={12} /> Clear Chat
                    </button>
                  )}
                </div>

                <div style={{ flex: 1, overflowY: 'auto', marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {chatMessages.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '36px 16px', color: '#64748b' }}>
                      <div style={{
                        width: 52, height: 52, borderRadius: '50%',
                        background: 'rgba(212,168,67,0.1)', border: '1px solid rgba(212,168,67,0.2)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        color: '#f0d078', margin: '0 auto 14px',
                      }}>
                        <Sparkles size={26} />
                      </div>
                      <p style={{ fontSize: 15, fontWeight: 600, color: '#e2e8f0', marginBottom: 4 }}>Ask anything about this meeting</p>
                      <p style={{ color: '#64748b', fontSize: 12.5, marginBottom: 20 }}>
                        Grounded in speaker transcripts, key discussions, and recorded decisions.
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 420, margin: '0 auto' }}>
                        {[
                          'What were the main decisions?',
                          'Who was assigned action items and what are the deadlines?',
                          'Summarize the key discussion points',
                        ].map(q => (
                          <button
                            key={q}
                            type="button"
                            className="btn-secondary"
                            onClick={() => handleChat(undefined, q)}
                            style={{ fontSize: 13, textAlign: 'left', padding: '10px 14px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.08)' }}
                          >
                            &quot;{q}&quot;
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {chatMessages.map((msg, i) => (
                        <FormattedMessage key={i} content={msg.content} role={msg.role} sources={msg.sources} />
                      ))}
                      {chatLoading && (
                        <div style={{
                          alignSelf: 'flex-start', background: 'rgba(255, 255, 255, 0.03)',
                          border: '1px solid rgba(255, 255, 255, 0.07)', padding: '12px 16px',
                          borderRadius: 14, display: 'flex', gap: 10, alignItems: 'center', fontSize: 13, color: '#f0d078',
                        }}>
                          <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                          <span>Searching transcript & formulating response...</span>
                        </div>
                      )}
                      <div ref={chatEndRef} />
                    </div>
                  )}
                </div>

                <form onSubmit={e => handleChat(e)} style={{ display: 'flex', gap: 8, position: 'relative' }}>
                  <input
                    className="input-field"
                    placeholder={transcript.length === 0 ? 'Record or upload audio to chat...' : 'Ask about this meeting...'}
                    value={chatInput}
                    onChange={e => setChatInput(e.target.value)}
                    disabled={chatLoading || transcript.length === 0}
                    style={{ borderRadius: 12, height: 46, paddingRight: 50, background: 'rgba(255,255,255,0.04)', borderColor: 'rgba(255,255,255,0.1)' }}
                  />
                  <button
                    type="submit"
                    disabled={chatLoading || !chatInput.trim() || transcript.length === 0}
                    style={{
                      position: 'absolute', right: 6, top: 6, width: 34, height: 34, borderRadius: 8,
                      background: chatInput.trim() && !chatLoading ? 'linear-gradient(135deg, #d4a843, #e4bc5a)' : '#1e293b',
                      border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      cursor: chatInput.trim() && !chatLoading ? 'pointer' : 'default',
                      color: chatInput.trim() && !chatLoading ? '#0a1628' : '#64748b', transition: 'all 0.2s',
                    }}
                  >
                    <Send size={15} />
                  </button>
                </form>
              </div>
            )}

            {/* Actions Tab */}
            {activeTab === 'actions' && (
              <div className="animate-fade-in">
                {actions.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: '#64748b' }}>
                    <div style={{ fontSize: 48, marginBottom: 12 }}>📌</div>
                    <p>No action items extracted yet. Click Summarize to automatically extract action items from the transcript.</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {actions.map(action => (
                      <div key={action.id} className="glass-card" style={{ padding: 16 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8, gap: 12 }}>
                          <p style={{ fontSize: 14, color: '#e2e8f0', flex: 1, lineHeight: 1.5, margin: 0 }}>
                            {action.description}
                          </p>
                          <select
                            className="input-field"
                            value={action.status}
                            disabled={isReadOnly}
                            onChange={e => handleActionStatusUpdate(action.id, e.target.value)}
                            style={{ width: 140, fontSize: 12, padding: '6px 10px' }}
                          >
                            <option value="pending">⏳ Pending</option>
                            <option value="in_progress">🔄 In Progress</option>
                            <option value="completed">✅ Completed</option>
                            <option value="escalated">🚨 Escalated</option>
                          </select>
                        </div>
                        <div style={{ display: 'flex', gap: 16, fontSize: 12, color: '#94a3b8' }}>
                          <span>👤 {action.assigned_to || 'Unassigned'}</span>
                          {action.deadline && (
                            <span>📅 {new Date(action.deadline).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>
                          )}
                          {action.notes && <span>📝 {action.notes}</span>}
                          <span className={`badge badge-${action.status}`} style={{ fontSize: 10 }}>
                            {action.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Export Tab */}
            {activeTab === 'export' && (
              <div className="animate-fade-in">
                <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 20, color: '#d4a843' }}>
                  📤 Export Official Minutes of Meeting (MoM)
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {[
                    { format: 'pdf', icon: '📄', label: 'PDF Report', desc: 'Official formatted MoM' },
                    { format: 'docx', icon: '📃', label: 'Word Document', desc: 'Editable before distribution' },
                    { format: 'xlsx', icon: '📊', label: 'Excel Workbook', desc: 'Structured summary & action items' },
                    { format: 'json', icon: '{ }', label: 'JSON Data', desc: 'For system integration' },
                    { format: 'text', icon: '📋', label: 'Plain Text', desc: 'WhatsApp/Telegram ready' },
                  ].map(exp => (
                    <button
                      key={exp.format}
                      className="glass-card"
                      onClick={() => handleExport(exp.format)}
                      style={{
                        padding: 24, textAlign: 'center', cursor: 'pointer',
                        border: '1px solid rgba(255,255,255,0.06)', transition: 'all 0.2s',
                      }}
                    >
                      <div style={{ fontSize: 32, marginBottom: 8 }}>{exp.icon}</div>
                      <div style={{ fontSize: 14, fontWeight: 600, color: '#e2e8f0' }}>{exp.label}</div>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>{exp.desc}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Speaker Mapping Modal */}
      {showSpeakerModal && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 100,
            background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
          onClick={e => e.target === e.currentTarget && setShowSpeakerModal(false)}
        >
          <div className="glass-card animate-slide-up" style={{ padding: 36, width: 480 }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20, color: '#f0d078' }}>
              👥 Map Speaker Identities
            </h2>
            <p style={{ fontSize: 13, color: '#94a3b8', marginBottom: 20 }}>
              Assign real names to detected speakers
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {Object.keys(speakerMappings).map(label => (
                <div key={label} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: '#94a3b8', width: 120 }}>{label}</span>
                  <span style={{ color: '#64748b' }}>→</span>
                  <input
                    className="input-field"
                    placeholder="e.g. Minister Sharma"
                    value={speakerMappings[label]}
                    onChange={e => setSpeakerMappings({ ...speakerMappings, [label]: e.target.value })}
                  />
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
              <button className="btn-secondary" onClick={() => setShowSpeakerModal(false)} style={{ flex: 1 }}>Cancel</button>
              <button className="btn-primary" onClick={handleSpeakerMap} style={{ flex: 1 }}>Apply Mapping</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
