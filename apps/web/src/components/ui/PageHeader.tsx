'use client';

import React from 'react';

export interface PageHeaderProps {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}

export function PageHeader({ icon, title, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="card ym-page-header">
      <div className="ym-page-header-main">
        <span className="ym-page-header-icon" aria-hidden="true">
          {icon}
        </span>
        <div style={{ minWidth: 0 }}>
          <h1 className="ym-page-header-title">{title}</h1>
          {subtitle && <p className="ym-page-header-sub">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="ym-page-header-actions">{actions}</div>}
    </header>
  );
}
