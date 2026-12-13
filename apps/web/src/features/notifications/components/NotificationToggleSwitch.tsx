'use client';

import React from 'react';

export interface NotificationToggleSwitchProps {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}

/**
 * Facebook / Meta-grade accessible animated pill switch (`role="switch"`).
 * Automatically adapts slide direction in RTL and LTR via CSS logical rules.
 */
export function NotificationToggleSwitch({
  checked,
  disabled = false,
  label,
  onChange,
}: NotificationToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`ym-ntf-switch ${checked ? 'is-on' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="ym-ntf-switch-thumb" aria-hidden="true" />
    </button>
  );
}
