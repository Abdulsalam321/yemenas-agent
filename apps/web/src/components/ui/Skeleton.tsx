'use client';

import React from 'react';

export function PostCardSkeleton() {
  return (
    <div className="post-card ds-skel-card" aria-hidden="true">
      <div className="post-author-row" style={{ marginBottom: '0.85rem' }}>
        <div className="ds-skel ds-skel-circle" />
        <div style={{ flex: 1 }}>
          <div className="ds-skel ds-skel-line" style={{ width: '38%', height: 13, marginBottom: 7 }} />
          <div className="ds-skel ds-skel-line" style={{ width: '24%', height: 10 }} />
        </div>
      </div>
      <div className="ds-skel ds-skel-line" style={{ width: '92%', height: 13, marginBottom: 8 }} />
      <div className="ds-skel ds-skel-line" style={{ width: '76%', height: 13, marginBottom: 14 }} />
      <div className="ds-skel ds-skel-rect" style={{ height: 150, borderRadius: 10 }} />
    </div>
  );
}

export function ProfileHeroSkeleton() {
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden' }} aria-hidden="true">
      <div className="ds-skel" style={{ height: 150, width: '100%' }} />
      <div style={{ padding: '1rem 1.25rem' }}>
        <div className="ds-skel ds-skel-line" style={{ width: '35%', height: 18, marginBottom: 10 }} />
        <div className="ds-skel ds-skel-line" style={{ width: '55%', height: 12 }} />
      </div>
    </div>
  );
}

export function ListRowSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack" style={{ gap: '0.65rem' }} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="post-author-row">
          <div className="ds-skel ds-skel-circle" style={{ width: 34, height: 34 }} />
          <div style={{ flex: 1 }}>
            <div className="ds-skel ds-skel-line" style={{ width: '48%', height: 12, marginBottom: 5 }} />
            <div className="ds-skel ds-skel-line" style={{ width: '30%', height: 10 }} />
          </div>
        </div>
      ))}
    </div>
  );
}
