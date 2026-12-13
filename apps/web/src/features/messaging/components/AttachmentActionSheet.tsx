'use client';

import React, { useEffect, useRef } from 'react';
import {
  BarChartIcon,
  CalendarIcon,
  FileTextIcon,
  ImageIcon,
  MapPinIcon,
  MicIcon,
  UserPlusIcon,
  VideoIcon,
} from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface AttachmentActionSheetProps {
  lang: Lang;
  isOpen: boolean;
  onClose: () => void;
  onSelectPhotoVideo: () => void;
  onSelectVoiceNote: () => void;
  onSelectDocument: () => void;
  onSelectContact: () => void;
  onSelectLocation: () => void;
  onSelectPoll: () => void;
  onSelectEvent: () => void;
}

export function AttachmentActionSheet({
  lang,
  isOpen,
  onClose,
  onSelectPhotoVideo,
  onSelectVoiceNote,
  onSelectDocument,
  onSelectContact,
  onSelectLocation,
  onSelectPoll,
  onSelectEvent,
}: AttachmentActionSheetProps) {
  const ar = lang === 'ar';
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const actions = [
    {
      id: 'media',
      label: ar ? 'صورة أو فيديو' : 'Photo or Video',
      icon: ImageIcon,
      color: '#3b82f6',
      handler: () => {
        onClose();
        onSelectPhotoVideo();
      },
    },
    {
      id: 'voice',
      label: ar ? 'تسجيل صوتي' : 'Voice Note',
      icon: MicIcon,
      color: '#ef4444',
      handler: () => {
        onClose();
        onSelectVoiceNote();
      },
    },
    {
      id: 'document',
      label: ar ? 'مستند / PDF' : 'Document / PDF',
      icon: FileTextIcon,
      color: '#8b5cf6',
      handler: () => {
        onClose();
        onSelectDocument();
      },
    },
    {
      id: 'contact',
      label: ar ? 'جهة اتصال' : 'Contact Card',
      icon: UserPlusIcon,
      color: '#10b981',
      handler: () => {
        onClose();
        onSelectContact();
      },
    },
    {
      id: 'location',
      label: ar ? 'موقع جغرافي' : 'Share Location',
      icon: MapPinIcon,
      color: '#f59e0b',
      handler: () => {
        onClose();
        onSelectLocation();
      },
    },
    {
      id: 'poll',
      label: ar ? 'استطلاع رأي' : 'Create Poll',
      icon: BarChartIcon,
      color: '#06b6d4',
      handler: () => {
        onClose();
        onSelectPoll();
      },
    },
    {
      id: 'event',
      label: ar ? 'موعد / فعالية' : 'Chat Event',
      icon: CalendarIcon,
      color: '#ec4899',
      handler: () => {
        onClose();
        onSelectEvent();
      },
    },
  ];

  return (
    <div className="ym-msg-attach-popover" ref={menuRef} role="dialog" aria-modal="true">
      <div className="ym-msg-attach-grid">
        {actions.map((act) => {
          const Icon = act.icon;
          return (
            <button
              key={act.id}
              type="button"
              className="ym-msg-attach-item"
              onClick={act.handler}
            >
              <span className="ym-msg-attach-icon-circle" style={{ backgroundColor: `${act.color}15`, color: act.color }}>
                <Icon size={20} />
              </span>
              <span className="ym-msg-attach-label">{act.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
