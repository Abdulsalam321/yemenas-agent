'use client';

import React, { useEffect } from 'react';
import { CheckCircleIcon, XIcon } from '../Icons';

export interface ToastProps {
  type: 'success' | 'error';
  message: string;
  onDismiss: () => void;
}

export function ToastBanner({ type, message, onDismiss }: ToastProps) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, type === 'error' ? 7500 : 4500);
    return () => window.clearTimeout(timer);
  }, [message, type, onDismiss]);

  return (
    <div className={`ds-toast ds-toast-${type}`} role={type === 'error' ? 'alert' : 'status'}>
      <span className="ds-toast-icon">
        {type === 'success' ? <CheckCircleIcon size={18} /> : <span aria-hidden="true">!</span>}
      </span>
      <span className="ds-toast-text">{message}</span>
      <button type="button" className="ds-toast-close" onClick={onDismiss} aria-label="Dismiss">
        <XIcon size={15} />
      </button>
    </div>
  );
}
