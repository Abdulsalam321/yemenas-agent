'use client';

import React, { useState } from 'react';
import { BarChartIcon, PlusIcon, TrashIcon, XIcon } from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface CreatePollModalProps {
  lang: Lang;
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (data: {
    question: string;
    options: string[];
    allowsMultiple: boolean;
    isAnonymous: boolean;
  }) => void;
}

export function CreatePollModal({
  lang,
  isOpen,
  isSubmitting,
  onClose,
  onSubmit,
}: CreatePollModalProps) {
  const ar = lang === 'ar';
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [allowsMultiple, setAllowsMultiple] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleAddOption = () => {
    if (options.length >= 10) return;
    setOptions((prev) => [...prev, '']);
  };

  const handleRemoveOption = (index: number) => {
    if (options.length <= 2) return;
    setOptions((prev) => prev.filter((_, i) => i !== index));
  };

  const handleOptionChange = (index: number, val: string) => {
    setOptions((prev) => {
      const next = [...prev];
      next[index] = val;
      return next;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedQ = question.trim();
    if (!trimmedQ) {
      setError(ar ? 'يرجى إدخال سؤال الاستطلاع' : 'Please enter poll question');
      return;
    }
    const cleanOpts = options.map((o) => o.trim()).filter((o) => o.length > 0);
    if (cleanOpts.length < 2) {
      setError(ar ? 'يلزم إدخال خيارين على الأقل' : 'At least 2 options are required');
      return;
    }
    onSubmit({
      question: trimmedQ,
      options: cleanOpts,
      allowsMultiple,
      isAnonymous,
    });
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div
        className="ym-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ym-poll-title"
      >
        <div className="ym-modal-head">
          <div className="ym-modal-title-wrap">
            <span className="ym-modal-icon-badge" style={{ color: '#06b6d4', background: '#06b6d415' }}>
              <BarChartIcon size={20} />
            </span>
            <h3 id="ym-poll-title">{ar ? 'إنشاء استطلاع رأي' : 'Create Poll'}</h3>
          </div>
          <button type="button" className="ym-modal-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="ym-modal-body">
          {error && <div className="ym-modal-alert danger">{error}</div>}

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'سؤال الاستطلاع' : 'Poll Question'}</label>
            <input
              type="text"
              className="ym-form-input"
              maxLength={300}
              placeholder={ar ? 'اطرح سؤالاً...' : 'Ask a question...'}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'خيارات الإجابة' : 'Options'}</label>
            <div className="ym-poll-options-list">
              {options.map((opt, i) => (
                <div key={i} className="ym-poll-opt-row">
                  <input
                    type="text"
                    className="ym-form-input"
                    maxLength={100}
                    placeholder={`${ar ? 'الخيار' : 'Option'} ${i + 1}`}
                    value={opt}
                    onChange={(e) => handleOptionChange(i, e.target.value)}
                    required
                  />
                  {options.length > 2 && (
                    <button
                      type="button"
                      className="ym-poll-del-opt"
                      onClick={() => handleRemoveOption(i)}
                      title={ar ? 'حذف الخيار' : 'Remove option'}
                    >
                      <TrashIcon size={16} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {options.length < 10 && (
              <button
                type="button"
                className="ym-poll-add-opt-btn"
                onClick={handleAddOption}
              >
                <PlusIcon size={16} />
                <span>{ar ? 'إضافة خيار' : 'Add Option'}</span>
              </button>
            )}
          </div>

          <div className="ym-poll-toggles">
            <label className="ym-checkbox-row">
              <input
                type="checkbox"
                checked={allowsMultiple}
                onChange={(e) => setAllowsMultiple(e.target.checked)}
              />
              <span>{ar ? 'السماح باختيار أكثر من إجابة' : 'Allow multiple answers'}</span>
            </label>
            <label className="ym-checkbox-row">
              <input
                type="checkbox"
                checked={isAnonymous}
                onChange={(e) => setIsAnonymous(e.target.checked)}
              />
              <span>{ar ? 'تصويت سري (إخفاء هويات المصوتين)' : 'Anonymous voting (hide voter identities)'}</span>
            </label>
          </div>

          <div className="ym-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
              {isSubmitting ? (ar ? 'جاري الإنشاء...' : 'Creating...') : (ar ? 'مشاركة الاستطلاع' : 'Send Poll')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
