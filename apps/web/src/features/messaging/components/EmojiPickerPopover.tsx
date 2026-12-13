'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lang } from '../../../lib/i18n';

export const QUICK_REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '🙏', '👍'] as const;

interface EmojiEntry {
  emoji: string;
  ar: string;
  en: string;
  category: 'smileys' | 'gestures' | 'hearts' | 'objects';
}

const CURATED_EMOJIS: EmojiEntry[] = [
  { emoji: '😀', ar: 'ابتسامة سعيد', en: 'smile happy', category: 'smileys' },
  { emoji: '😂', ar: 'ضحك دموع', en: 'laugh joy lol', category: 'smileys' },
  { emoji: '😊', ar: 'ابتسامة لطيفة', en: 'blush warm', category: 'smileys' },
  { emoji: '😍', ar: 'حب عيون قلوب', en: 'love heart eyes', category: 'smileys' },
  { emoji: '🥰', ar: 'محبة مودة', en: 'adore hearts', category: 'smileys' },
  { emoji: '😎', ar: 'رائع نظارات', en: 'cool sunglasses', category: 'smileys' },
  { emoji: '🤔', ar: 'تفكير تساؤل', en: 'think question', category: 'smileys' },
  { emoji: '😮', ar: 'دهشة مفاجأة', en: 'wow surprised', category: 'smileys' },
  { emoji: '😢', ar: 'حزن بكاء', en: 'sad cry tear', category: 'smileys' },
  { emoji: '😡', ar: 'غضب', en: 'angry mad', category: 'smileys' },
  { emoji: '👍', ar: 'موافق اعجاب ممتاز', en: 'thumbs up like ok', category: 'gestures' },
  { emoji: '👎', ar: 'رفض غير موافق', en: 'thumbs down', category: 'gestures' },
  { emoji: '👏', ar: 'تصفيق احسنت', en: 'clap bravo', category: 'gestures' },
  { emoji: '🙏', ar: 'شكرا دعاء رجاء', en: 'thanks pray please', category: 'gestures' },
  { emoji: '🤝', ar: 'مصافحة اتفاق', en: 'handshake deal', category: 'gestures' },
  { emoji: '👋', ar: 'سلام مرحبا وداعا', en: 'wave hello hi', category: 'gestures' },
  { emoji: '❤️', ar: 'قلب حب احمر', en: 'red heart love', category: 'hearts' },
  { emoji: '🔥', ar: 'نار حماس رائع', en: 'fire hot lit', category: 'hearts' },
  { emoji: '✨', ar: 'لمعان نجوم', en: 'sparkles stars', category: 'hearts' },
  { emoji: '🎉', ar: 'احتفال مبروك', en: 'party congrats', category: 'hearts' },
  { emoji: '🌹', ar: 'وردة زهرة', en: 'rose flower', category: 'hearts' },
  { emoji: '☕', ar: 'قهوة بن يمني', en: 'coffee tea', category: 'objects' },
  { emoji: '📍', ar: 'موقع مكان', en: 'location pin', category: 'objects' },
  { emoji: '📅', ar: 'موعد مناسبة تقويم', en: 'calendar event', category: 'objects' },
];

export interface EmojiPickerPopoverProps {
  lang: Lang;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

/**
 * Lightweight zero-CDN RTL/LTR keyboard-accessible Unicode Emoji Picker (Phase 2E / CHAT-REC-07).
 */
export function EmojiPickerPopover({ lang, onSelect, onClose }: EmojiPickerPopoverProps) {
  const ar = lang === 'ar';
  const [search, setSearch] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return CURATED_EMOJIS;
    return CURATED_EMOJIS.filter(
      (e) => e.ar.includes(q) || e.en.toLowerCase().includes(q) || e.emoji === q,
    );
  }, [search]);

  return (
    <div
      role="dialog"
      aria-label={ar ? 'اختيار رمز تعبيري' : 'Choose an emoji'}
      dir={ar ? 'rtl' : 'ltr'}
      style={{
        background: 'var(--yamna-surface)',
        border: '1px solid var(--yamna-border)',
        borderRadius: 14,
        padding: '0.6rem',
        width: 268,
        boxShadow: '0 10px 28px rgba(0,0,0,0.16)',
      }}
    >
      <input
        ref={inputRef}
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={ar ? 'ابحث عن رمز تعبيري...' : 'Search emoji...'}
        aria-label={ar ? 'بحث في الرموز التعبيرية' : 'Search emojis'}
        style={{
          width: '100%',
          padding: '0.4rem 0.6rem',
          borderRadius: 8,
          border: '1px solid var(--yamna-border)',
          background: 'var(--yamna-bg)',
          color: 'var(--yamna-text-primary)',
          fontSize: '0.84rem',
          marginBottom: '0.5rem',
        }}
      />
      <div
        role="listbox"
        aria-label={ar ? 'قائمة الرموز التعبيرية' : 'Emoji list'}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(6, 1fr)',
          gap: '0.25rem',
          maxHeight: 180,
          overflowY: 'auto',
        }}
      >
        {filtered.map((item) => (
          <button
            key={item.emoji}
            type="button"
            role="option"
            aria-label={ar ? item.ar : item.en}
            onClick={() => {
              onSelect(item.emoji);
              onClose();
            }}
            style={{
              fontSize: '1.25rem',
              lineHeight: 1,
              padding: '0.45rem',
              minHeight: 38,
              borderRadius: 8,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
            }}
          >
            {item.emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
