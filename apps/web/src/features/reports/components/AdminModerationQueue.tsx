'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  XIcon,
} from '../../../components/Icons';
import { apiRequest, YamnaApiError } from '../../../lib/api';
import { formatRelativeTime } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import {
  ModerationQueueSummaryDto,
  reportReasonLabel,
  ReportStatus,
  reportStatusLabel,
  reportTargetLabel,
} from '../types';

export interface AdminModerationQueueProps {
  lang: Lang;
  token: string;
  canAct: boolean;
  onInspectProfile: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function AdminModerationQueue({
  lang,
  token,
  canAct,
  onInspectProfile,
  onFeedback,
}: AdminModerationQueueProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [targetFilter, setTargetFilter] = useState<string>('all');
  const [noteByReport, setNoteByReport] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const queueQuery = useQuery<ModerationQueueSummaryDto>({
    queryKey: ['admin', 'reports', statusFilter, targetFilter],
    enabled: Boolean(token),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (targetFilter !== 'all') qs.set('targetType', targetFilter);
      const res = await apiRequest<ModerationQueueSummaryDto>(
        `/admin/reports${qs.toString() ? `?${qs.toString()}` : ''}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const handleDecision = async (
    reportId: string,
    status: Exclude<ReportStatus, 'open'>,
  ) => {
    setBusyId(reportId);
    try {
      await apiRequest(`/admin/reports/${reportId}`, {
        method: 'PATCH',
        token,
        lang,
        body: {
          status,
          moderatorNote: noteByReport[reportId]?.trim() || undefined,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      await queryClient.invalidateQueries({ queryKey: ['feed'] });
      onFeedback(
        'success',
        status === 'resolved_removed'
          ? ar
            ? 'تمت إزالة المحتوى المخالف وتوثيق القرار وإشعار المُبلِّغ.'
            : 'Violating content removed, audited, and reporter notified.'
          : ar
            ? 'تم تحديث حالة البلاغ وتوثيق القرار في سجل التدقيق.'
            : 'Report status updated and recorded in audit log.',
      );
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setBusyId(null);
    }
  };

  const counts = queueQuery.data?.counts ?? {
    open: 0,
    inReview: 0,
    resolvedRemoved: 0,
    resolvedWarned: 0,
    dismissed: 0,
    total: 0,
  };
  const items = queueQuery.data?.items ?? [];

  return (
    <section className="card card-admin-header" data-admin-reports-queue="true">
      <div className="row-inline" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.85rem' }}>
        <h2 style={{ margin: 0 }}>
          <AlertTriangleIcon size={19} />
          <span>{ar ? 'طابور بلاغات المحتوى المسيء' : 'Abusive Content Reports Queue'}</span>
        </h2>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={queueQuery.isFetching}
          onClick={() => void queueQuery.refetch()}
        >
          <RefreshIcon size={14} />
          <span>{ar ? 'تحديث البلاغات' : 'Refresh'}</span>
        </button>
      </div>

      {/* Summary KPI Grid */}
      <div className="ym-mod-kpi-grid">
        <div className="ym-mod-kpi open">
          <strong>{counts.open}</strong>
          <span>{ar ? 'بلاغات مفتوحة' : 'Open Reports'}</span>
        </div>
        <div className="ym-mod-kpi review">
          <strong>{counts.inReview}</strong>
          <span>{ar ? 'قيد المراجعة' : 'In Review'}</span>
        </div>
        <div className="ym-mod-kpi removed">
          <strong>{counts.resolvedRemoved + counts.resolvedWarned}</strong>
          <span>{ar ? 'قرارات إشرافية منفّذة' : 'Actions Taken'}</span>
        </div>
        <div className="ym-mod-kpi">
          <strong>{counts.total}</strong>
          <span>{ar ? 'إجمالي البلاغات' : 'Total Reports'}</span>
        </div>
      </div>

      {/* Filters */}
      <div className="ym-mod-filter-row">
        <select
          className="select"
          aria-label={ar ? 'تصفية حسب الحالة' : 'Filter by status'}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">{ar ? 'كل الحالات' : 'All Statuses'}</option>
          <option value="open">{ar ? 'مفتوحة' : 'Open'}</option>
          <option value="in_review">{ar ? 'قيد المراجعة' : 'In Review'}</option>
          <option value="resolved_removed">{ar ? 'تمت إزالة المحتوى' : 'Content Removed'}</option>
          <option value="resolved_warned">{ar ? 'تم التحذير' : 'Warned'}</option>
          <option value="dismissed">{ar ? 'تم الإغلاق' : 'Dismissed'}</option>
        </select>

        <select
          className="select"
          aria-label={ar ? 'تصفية حسب نوع المحتوى' : 'Filter by target type'}
          value={targetFilter}
          onChange={(e) => setTargetFilter(e.target.value)}
        >
          <option value="all">{ar ? 'كل أنواع المحتوى' : 'All Content Types'}</option>
          <option value="post">{ar ? 'المنشورات' : 'Posts'}</option>
          <option value="comment">{ar ? 'التعليقات' : 'Comments'}</option>
          <option value="reel">{ar ? 'الريلز' : 'Reels'}</option>
          <option value="reel_comment">{ar ? 'تعليقات الريلز' : 'Reel Comments'}</option>
          <option value="story">{ar ? 'القصص' : 'Stories'}</option>
          <option value="user">{ar ? 'الحسابات' : 'Profiles'}</option>
          <option value="group">{ar ? 'المجموعات' : 'Groups'}</option>
        </select>
      </div>

      {queueQuery.isPending ? (
        <div className="stack" style={{ gap: '0.65rem' }}>
          <div className="ds-skel" style={{ height: 110, borderRadius: 12 }} />
          <div className="ds-skel" style={{ height: 110, borderRadius: 12 }} />
        </div>
      ) : items.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '1.6rem 1rem', color: 'var(--yamna-text-secondary)' }}>
          <ShieldIcon size={28} />
          <p style={{ margin: '0.45rem 0 0', fontSize: '0.9rem' }}>
            {ar ? 'لا توجد بلاغات مطابقة للتصفية الحالية.' : 'No reports match the selected filters.'}
          </p>
        </div>
      ) : (
        <div className="ym-mod-list">
          {items.map((rep) => {
            const isActionable = rep.status === 'open' || rep.status === 'in_review';
            const isBusy = busyId === rep.id;
            return (
              <article key={rep.id} className={`ym-mod-card is-${rep.status}`}>
                <div className="ym-mod-card-head">
                  <div className="ym-mod-badges">
                    <span className="ym-rep-target-badge">
                      {reportTargetLabel(rep.targetType, ar)} #{rep.targetId}
                    </span>
                    <span className={`ym-rep-status-pill ${rep.status}`}>
                      {reportStatusLabel(rep.status, ar)}
                    </span>
                    <span className="badge">{reportReasonLabel(rep.reasonCode, ar)}</span>
                  </div>
                  <span style={{ fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                    #{rep.id} · {formatRelativeTime(rep.createdAt, lang)}
                  </span>
                </div>

                {rep.targetSnapshot && (
                  <div className="ym-mod-snapshot" dir="auto">
                    {rep.targetSnapshot}
                  </div>
                )}

                {rep.details && (
                  <div style={{ fontSize: '0.84rem', color: 'var(--yamna-text-secondary)' }} dir="auto">
                    <strong>{ar ? 'تفاصيل المُبلِّغ: ' : 'Reporter details: '}</strong>
                    {rep.details}
                  </div>
                )}

                <div className="ym-mod-meta-row">
                  <span>
                    {ar ? 'المُبلِّغ: ' : 'Reporter: '}
                    <button
                      type="button"
                      className="ds-text-action"
                      onClick={() => onInspectProfile(rep.reporter.username)}
                    >
                      {rep.reporter.fullName} (@{rep.reporter.username})
                    </button>
                  </span>
                  {rep.targetOwner && (
                    <span>
                      {ar ? 'صاحب المحتوى: ' : 'Target owner: '}
                      <button
                        type="button"
                        className="ds-text-action"
                        onClick={() => onInspectProfile(rep.targetOwner!.username)}
                      >
                        {rep.targetOwner.fullName} (@{rep.targetOwner.username})
                      </button>
                    </span>
                  )}
                  {rep.moderator && (
                    <span>
                      {ar ? 'المشرف: ' : 'Reviewed by: '}
                      <strong>@{rep.moderator.username}</strong>
                    </span>
                  )}
                </div>

                {rep.moderatorNote && !isActionable && (
                  <div style={{ fontSize: '0.82rem', color: 'var(--yamna-text-secondary)' }} dir="auto">
                    <strong>{ar ? 'ملاحظة القرار: ' : 'Decision note: '}</strong>
                    {rep.moderatorNote}
                  </div>
                )}

                {canAct && isActionable && (
                  <div className="ym-mod-actions-bar">
                    <input
                      className="input ym-mod-note-input"
                      dir="auto"
                      placeholder={ar ? 'ملاحظة إشرافية اختيارية (تظهر للمُبلِّغ)...' : 'Optional moderator note...'}
                      value={noteByReport[rep.id] ?? ''}
                      onChange={(e) =>
                        setNoteByReport((prev) => ({ ...prev, [rep.id]: e.target.value }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={isBusy}
                      onClick={() => void handleDecision(rep.id, 'resolved_removed')}
                    >
                      <TrashIcon size={14} />
                      <span>
                        {rep.targetType === 'user'
                          ? ar
                            ? 'تقييد الحساب'
                            : 'Restrict Account'
                          : rep.targetType === 'group'
                            ? ar
                              ? 'تعليق المجموعة'
                              : 'Suspend Group'
                            : ar
                              ? 'إزالة المحتوى'
                              : 'Remove Content'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={isBusy}
                      onClick={() => void handleDecision(rep.id, 'resolved_warned')}
                    >
                      <CheckCircleIcon size={14} />
                      <span>{ar ? 'تحذير' : 'Warn'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={isBusy}
                      onClick={() => void handleDecision(rep.id, 'dismissed')}
                    >
                      <XIcon size={14} />
                      <span>{ar ? 'رفض البلاغ' : 'Dismiss'}</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
