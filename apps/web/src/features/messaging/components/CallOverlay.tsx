'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  PhoneIcon,
  PhoneOffIcon,
  VideoIcon,
  VolumeOffIcon,
  VolumeOnIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { Lang } from '../../../lib/i18n';
import { PeerMini } from '../types';

export type CallUiState =
  | 'idle'
  | 'initiating'
  | 'ringing_outgoing'
  | 'ringing_incoming'
  | 'active'
  | 'ended';

interface CallOverlayProps {
  lang: Lang;
  token: string;
  isOpen: boolean;
  callType: 'voice' | 'video';
  callState: CallUiState;
  peer: PeerMini;
  durationSeconds: number;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  isMuted: boolean;
  isVideoOff: boolean;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onAccept: () => void;
  onReject: () => void;
  onEnd: () => void;
}

export function CallOverlay({
  lang,
  token,
  isOpen,
  callType,
  callState,
  peer,
  durationSeconds,
  localStream,
  remoteStream,
  isMuted,
  isVideoOff,
  onToggleMute,
  onToggleVideo,
  onAccept,
  onReject,
  onEnd,
}: CallOverlayProps) {
  const ar = lang === 'ar';
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (localVideoRef.current && localStream) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  if (!isOpen || callState === 'idle') return null;

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const getStatusLabel = () => {
    switch (callState) {
      case 'initiating':
        return ar ? 'جاري بدء المكالمة...' : 'Initiating call...';
      case 'ringing_outgoing':
        return ar ? 'يرن...' : 'Ringing...';
      case 'ringing_incoming':
        return ar
          ? callType === 'video'
            ? 'مكالمة فيديو واردة...'
            : 'مكالمة صوتية واردة...'
          : callType === 'video'
            ? 'Incoming video call...'
            : 'Incoming voice call...';
      case 'active':
        return formatDuration(durationSeconds);
      case 'ended':
        return ar ? 'تم إنهاء المكالمة' : 'Call ended';
      default:
        return '';
    }
  };

  const isVideo = callType === 'video';

  return (
    <div className="ym-call-overlay-backdrop">
      <div className={`ym-call-overlay-card ${isVideo ? 'video-mode' : 'voice-mode'}`}>
        {/* Header with peer info */}
        <div className="ym-call-head">
          <div className="ym-call-peer-info">
            <h3 className="ym-call-name">{peer.fullName}</h3>
            <span className="ym-call-status-badge">{getStatusLabel()}</span>
          </div>
        </div>

        {/* Video or Avatar Stage */}
        <div className="ym-call-stage">
          {isVideo && callState === 'active' ? (
            <div className="ym-call-video-grid">
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className="ym-call-remote-video"
              />
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className="ym-call-local-video"
              />
            </div>
          ) : (
            <div className="ym-call-avatar-stage">
              <div className={`ym-call-avatar-wrap ${callState === 'active' ? 'active-pulse' : 'ringing-pulse'}`}>
                <Avatar
                  name={peer.fullName}
                  mediaId={peer.avatarMediaId}
                  token={token}
                  size="xl"
                />
              </div>
              <div className="ym-call-type-indicator">
                {isVideo ? <VideoIcon size={22} /> : <PhoneIcon size={22} />}
                <span>{isVideo ? (ar ? 'مكالمة فيديو' : 'Video Call') : (ar ? 'مكالمة صوتية' : 'Voice Call')}</span>
              </div>
            </div>
          )}
        </div>

        {/* Action Controls */}
        <div className="ym-call-controls">
          {callState === 'ringing_incoming' ? (
            <div className="ym-call-incoming-actions">
              <button
                type="button"
                className="ym-call-btn ym-call-reject"
                onClick={onReject}
                title={ar ? 'رفض' : 'Decline'}
              >
                <PhoneOffIcon size={24} />
              </button>
              <button
                type="button"
                className="ym-call-btn ym-call-accept"
                onClick={onAccept}
                title={ar ? 'رد' : 'Accept'}
              >
                <PhoneIcon size={24} />
              </button>
            </div>
          ) : (
            <div className="ym-call-active-actions">
              <button
                type="button"
                className={`ym-call-btn ym-call-util ${isMuted ? 'active' : ''}`}
                onClick={onToggleMute}
                title={isMuted ? (ar ? 'تشغيل المايك' : 'Unmute') : (ar ? 'كتم المايك' : 'Mute')}
              >
                {isMuted ? <VolumeOffIcon size={20} /> : <VolumeOnIcon size={20} />}
              </button>

              {isVideo && (
                <button
                  type="button"
                  className={`ym-call-btn ym-call-util ${isVideoOff ? 'active' : ''}`}
                  onClick={onToggleVideo}
                  title={isVideoOff ? (ar ? 'تشغيل الكاميرا' : 'Turn on camera') : (ar ? 'إيقاف الكاميرا' : 'Turn off camera')}
                >
                  <VideoIcon size={20} />
                </button>
              )}

              <button
                type="button"
                className="ym-call-btn ym-call-hangup"
                onClick={onEnd}
                title={ar ? 'إنهاء المكالمة' : 'End Call'}
              >
                <PhoneOffIcon size={24} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
