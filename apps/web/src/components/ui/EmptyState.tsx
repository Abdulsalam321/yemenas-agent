'use client';

import React from 'react';

export interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="card ds-empty-state">
      <div className="ds-empty-icon">{icon}</div>
      <h3 className="ds-empty-title">{title}</h3>
      <p className="ds-empty-desc">{description}</p>
      {action && <div className="ds-empty-action">{action}</div>}
    </div>
  );
}
