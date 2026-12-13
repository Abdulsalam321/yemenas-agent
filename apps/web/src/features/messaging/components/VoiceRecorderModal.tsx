'use client';

import React, { useEffect, useRef, useState } from 'react';
import { MicIcon, PauseIcon, PlayIcon, TrashIcon, XIcon } from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface VoiceRecorderModalProps {
  lang: Lang;
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (audioBlob: Blob, durationSeconds: number) => void;
}

export function VoiceRecorderModal({
  lang,
  isOpen,
  isSubmitting,
  onClose,
  onSubmit,
}: VoiceRecorderModalProps) {
  const ar = lang === 'ar';
  const [isRecording, setIsRecording] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
        mediaRecorderRef.current.stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [recordedUrl]);

  if (!isOpen) return null;

  const startRecording = async () => {
    try {
      setError(null);
      setRecordedBlob(null);
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      setRecordedUrl(null);
      setDuration(0);

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/ogg';
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const fullBlob = new Blob(chunksRef.current, { type: mime });
        setRecordedBlob(fullBlob);
        const url = URL.createObjectURL(fullBlob);
        setRecordedUrl(url);
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start(100);
      mediaRecorderRef.current = recorder;
      setIsRecording(true);

      const startTime = Date.now();
      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startTime) / 1000);
        setDuration(sec);
        if (sec >= 120) {
          stopRecording(); // Cap voice note at 2 minutes
        }
      }, 500);
    } catch {
      setError(
        ar
          ? 'تعذر الوصول إلى الميكروفون. يرجى التأكد من توصيله ومنح إذن المتصفح.'
          : 'Could not access microphone. Please allow permissions.',
      );
    }
  };

  const stopRecording = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const togglePreview = () => {
    if (!audioPreviewRef.current) return;
    if (isPlayingPreview) {
      audioPreviewRef.current.pause();
      setIsPlayingPreview(false);
    } else {
      audioPreviewRef.current.play();
      setIsPlayingPreview(true);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const handleSend = () => {
    if (!recordedBlob) return;
    onSubmit(recordedBlob, Math.max(1, duration));
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div
        className="ym-modal-card voice-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ym-voice-title"
      >
        <div className="ym-modal-head">
          <div className="ym-modal-title-wrap">
            <span className="ym-modal-icon-badge" style={{ color: '#ef4444', background: '#ef444415' }}>
              <MicIcon size={20} />
            </span>
            <h3 id="ym-voice-title">{ar ? 'تسجيل ملاحظة صوتية' : 'Record Voice Note'}</h3>
          </div>
          <button type="button" className="ym-modal-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <div className="ym-modal-body ym-voice-body">
          {error && <div className="ym-modal-alert danger">{error}</div>}

          <div className="ym-voice-stage">
            <div className={`ym-voice-mic-circle ${isRecording ? 'recording' : ''}`}>
              <MicIcon size={42} />
            </div>

            <div className="ym-voice-timer ltr">{formatTimer(duration)}</div>

            {isRecording && (
              <div className="ym-voice-waveform-anim">
                <span /><span /><span /><span /><span /><span /><span /><span />
              </div>
            )}

            {recordedUrl && (
              <div className="ym-voice-preview-row">
                <button
                  type="button"
                  className="btn btn-secondary ym-voice-play-btn"
                  onClick={togglePreview}
                >
                  {isPlayingPreview ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
                  <span>{isPlayingPreview ? (ar ? 'إيقاف' : 'Pause') : (ar ? 'استماع للتسجيل' : 'Play Preview')}</span>
                </button>
                <audio
                  ref={audioPreviewRef}
                  src={recordedUrl}
                  onEnded={() => setIsPlayingPreview(false)}
                  className="hidden"
                />
                <button
                  type="button"
                  className="btn btn-secondary ym-voice-reset-btn"
                  onClick={() => {
                    setRecordedBlob(null);
                    setRecordedUrl(null);
                    setDuration(0);
                  }}
                  title={ar ? 'إعادة التسجيل' : 'Record again'}
                >
                  <TrashIcon size={16} />
                </button>
              </div>
            )}
          </div>

          <div className="ym-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>

            {!recordedBlob ? (
              isRecording ? (
                <button type="button" className="btn btn-danger" onClick={stopRecording}>
                  {ar ? 'إيقاف التسجيل' : 'Stop Recording'}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={startRecording}>
                  {ar ? 'بدء التسجيل' : 'Start Recording'}
                </button>
              )
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSend}
                disabled={isSubmitting}
              >
                {isSubmitting ? (ar ? 'جاري الإرسال...' : 'Sending...') : (ar ? 'إرسال الملاحظة الصوتية' : 'Send Voice Note')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
