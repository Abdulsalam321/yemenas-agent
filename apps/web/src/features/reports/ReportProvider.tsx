'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BanIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FlagIcon,
  ShieldIcon,
  XIcon,
} from '../../components/Icons';
import { apiRequest, YamnaApiError } from '../../lib/api';
import { formatRelativeTime } from '../../lib/format';
import type { Lang } from '../../lib/i18n';
import {
  ContentReportDto,
  REPORT_REASONS,
  ReportReasonCode,
  reportReasonLabel,
  reportStatusLabel,
  ReportTargetInput,
  reportTargetLabel,
} from './types';

export interface ReportContextValue {
  currentUserId: string | null;
  openReport: (target: ReportTargetInput) => void;
  openSupportInbox: () => void;
}

const ReportContext = createContext<ReportContextValue>({
  currentUserId: null,
  openReport: () => undefined,
  openSupportInbox: () => undefined,
});

export function useReportContent(): ReportContextValue {
  return useContext(ReportContext);
}

export function SupportInboxMenuItem({
  ar,
  onAfterClick,
}: {
  ar: boolean;
  onAfterClick?: () => void;
}) {
  const { openSupportInbox } = useReportContent();
  return (
    <button
      type="button"
      className="rail-link"
      data-account-support-inbox="true"
      onClick={() => {
        onAfterClick?.();
        openSupportInbox();
      }}
    >
      <AlertTriangleIcon size={17} />
      <span>{ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox & Reports'}</span>
    </button>
  );
}

interface ReportProviderProps {
  token: string | null;
  lang: Lang;
  currentUserId: string | null;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
  children: React.ReactNode;
}

export function ReportProvider({
  token,
  lang,
  currentUserId,
  onFeedback,
  children,
}: ReportProviderProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();

  const [target, setTarget] = useState<ReportTargetInput | null>(null);
  const [step, setStep] = useState<'reason' | 'details' | 'done'>('reason');
  const [selectedReason, setSelectedReason] = useState<ReportReasonCode | null>(null);
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedReport, setSubmittedReport] = useState<ContentReportDto | null>(null);
  const [blockedOwnerDone, setBlockedOwnerDone] = useState(false);
  const [blockingBusy, setBlockingBusy] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);

  const openReport = useCallback(
    (nextTarget: ReportTargetInput) => {
      if (!token) return;
      if (nextTarget.targetOwnerId && currentUserId && nextTarget.targetOwnerId === currentUserId) {
        onFeedback('error', ar ? 'لا يمكنك الإبلاغ عن المحتوى الخاص بك.' : 'You cannot report your own content.');
        return;
      }
      setInboxOpen(false);
      setTarget(nextTarget);
      setStep('reason');
      setSelectedReason(null);
      setDetails('');
      setSubmittedReport(null);
      setBlockedOwnerDone(false);
    },
    [token, currentUserId, onFeedback, ar],
  );

  const closeReport = useCallback(() => {
    setTarget(null);
    setStep('reason');
    setSelectedReason(null);
    setDetails('');
    setSubmittedReport(null);
    setBlockedOwnerDone(false);
  }, []);

  const openSupportInbox = useCallback(() => {
    if (!token) return;
    setTarget(null);
    setInboxOpen(true);
    void queryClient.invalidateQueries({ queryKey: ['reports', 'mine'] });
  }, [token, queryClient]);

  // Escape key closes active modal cleanly
  useEffect(() => {
    if (!target && !inboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (target) closeReport();
        else if (inboxOpen) setInboxOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, inboxOpen, closeReport]);

  const myReportsQuery = useQuery<ContentReportDto[]>({
    queryKey: ['reports', 'mine'],
    enabled: Boolean(token && inboxOpen),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ContentReportDto[]>('/reports/mine', { token: token!, lang, signal });
      return res.data;
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !target || !selectedReason) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<ContentReportDto>('/reports', {
        method: 'POST',
        token,
        lang,
        body: {
          targetType: target.targetType,
          targetId: target.targetId,
          reasonCode: selectedReason,
          details: details.trim() || undefined,
        },
      });
      setSubmittedReport(res.data);
      setStep('done');
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      onFeedback(
        'success',
        ar ? 'تم استلام بلاغك بنجاح وسيتم مراجعته بسرية.' : 'Report submitted confidentially for review.',
      );
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const resolvedOwnerId = submittedReport?.targetOwner?.id ?? target?.targetOwnerId ?? null;
  const resolvedOwnerName =
    submittedReport?.targetOwner?.fullName ?? target?.targetOwnerName ?? (ar ? 'هذا المستخدم' : 'this user');

  const handleInstantBlock = async () => {
    if (!token || !resolvedOwnerId || resolvedOwnerId === currentUserId || blockedOwnerDone) return;
    setBlockingBusy(true);
    try {
      await apiRequest(`/blocks/${resolvedOwnerId}`, {
        method: 'POST',
        token,
        lang,
      });
      setBlockedOwnerDone(true);
      void queryClient.invalidateQueries({ queryKey: ['feed'] });
      void queryClient.invalidateQueries({ queryKey: ['reels'] });
      onFeedback(
        'success',
        ar
          ? `تم حظر ${resolvedOwnerName} ولن يظهر محتواه لك بعد الآن.`
          : `Blocked ${resolvedOwnerName}. You will no longer see their content.`,
      );
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setBlockingBusy(false);
    }
  };

  const targetTypeName = target ? reportTargetLabel(target.targetType, ar) : '';

  return (
    <ReportContext.Provider value={{ currentUserId, openReport, openSupportInbox }}>
      {children}

      {/* ====================================================================
       * 1. FACEBOOK-GRADE 3-STEP GUIDED ABUSIVE CONTENT REPORT MODAL
       * ==================================================================== */}
      {target && (
        <div
          className="ym-rep-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ym-rep-dialog-title"
          data-report-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeReport();
          }}
        >
          <div className="ym-rep-modal">
            <header className="ym-rep-header">
              <div className="row-inline" style={{ gap: '0.5rem' }}>
                {step === 'details' && (
                  <button
                    type="button"
                    className="fb-circle-btn"
                    aria-label={ar ? 'رجوع' : 'Back'}
                    onClick={() => setStep('reason')}
                  >
                    <ArrowRightIcon size={17} />
                  </button>
                )}
                <h2 id="ym-rep-dialog-title" className="ym-rep-header-title">
                  <span className="ym-rep-header-icon">
                    <AlertTriangleIcon size={17} />
                  </span>
                  <span>
                    {step === 'done'
                      ? ar
                        ? 'تم استلام البلاغ'
                        : 'Report Submitted'
                      : ar
                        ? `إبلاغ عن ${targetTypeName} مسيء`
                        : `Report Abusive ${targetTypeName}`}
                  </span>
                </h2>
              </div>

              <button
                type="button"
                className="fb-circle-btn"
                aria-label={ar ? 'إغلاق' : 'Close'}
                onClick={closeReport}
              >
                <XIcon size={17} />
              </button>
            </header>

            {/* STEP 1: CHOOSE ABUSE CATEGORY */}
            {step === 'reason' && (
              <div className="ym-rep-body">
                <div className="ym-rep-target-card">
                  <span className="ym-rep-target-badge">{targetTypeName}</span>
                  <div className="ym-rep-target-meta">
                    {target.targetOwnerName && (
                      <div className="ym-rep-target-owner" dir="auto">
                        {target.targetOwnerName}
                        {target.targetOwnerUsername ? ` (@${target.targetOwnerUsername})` : ''}
                      </div>
                    )}
                    {target.targetPreview && (
                      <div className="ym-rep-target-preview" dir="auto">
                        {target.targetPreview}
                      </div>
                    )}
                  </div>
                </div>

                <p className="ym-rep-lead">
                  {ar
                    ? 'لماذا تبلغ عن هذا المحتوى؟ سيبقى بلاغك سريًا تمامًا ولن نُخبر صاحب المحتوى بهويتك.'
                    : 'Why are you reporting this? Your report is completely confidential.'}
                </p>

                <div className="ym-rep-reason-list" role="list">
                  {REPORT_REASONS.map((reason) => (
                    <button
                      key={reason.code}
                      type="button"
                      role="listitem"
                      className="ym-rep-reason-row"
                      data-report-reason={reason.code}
                      onClick={() => {
                        setSelectedReason(reason.code);
                        setStep('details');
                      }}
                    >
                      <div className="ym-rep-reason-copy">
                        <span className="ym-rep-reason-title">{ar ? reason.titleAr : reason.titleEn}</span>
                        <span className="ym-rep-reason-desc">{ar ? reason.descAr : reason.descEn}</span>
                      </div>
                      <span className="ym-rep-reason-chevron" aria-hidden="true">
                        {ar ? <ChevronLeftIcon size={18} /> : <ChevronRightIcon size={18} />}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* STEP 2: OPTIONAL DETAILS & CONFIRM SUBMISSION */}
            {step === 'details' && selectedReason && (
              <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                <div className="ym-rep-body">
                  <div className="ym-rep-selected-pill">
                    <div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)', marginBottom: '0.12rem' }}>
                        {ar ? 'سبب البلاغ المختار:' : 'Selected reason:'}
                      </div>
                      <strong style={{ fontSize: '0.94rem' }}>{reportReasonLabel(selectedReason, ar)}</strong>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setStep('reason')}
                    >
                      {ar ? 'تغيير' : 'Change'}
                    </button>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label htmlFor="ym-rep-details-input" style={{ fontWeight: 700 }}>
                      {ar ? 'تفاصيل إضافية لفريق السلامة (اختياري)' : 'Additional details for our safety team (optional)'}
                    </label>
                    <textarea
                      id="ym-rep-details-input"
                      className="input"
                      dir="auto"
                      rows={4}
                      maxLength={1000}
                      placeholder={
                        ar
                          ? 'اشرح بإيجاز ما الذي يسيء أو يخالف معايير المجتمع في هذا المحتوى...'
                          : 'Briefly explain how this content violates YAMNA community standards...'
                      }
                      value={details}
                      onChange={(e) => setDetails(e.target.value)}
                    />
                  </div>

                  <div className="ym-rep-assurance">
                    <ShieldIcon size={18} />
                    <span>
                      {ar
                        ? 'يقوم فريق السلامة في يمنا بمراجعة البلاغ وفق معايير المجتمع اليمني المحترم، وسنرسل لك إشعارًا فور اتخاذ قرار.'
                        : 'YAMNA Safety reviews every report against our Community Standards and notifies you once a decision is made.'}
                    </span>
                  </div>
                </div>

                <footer className="ym-rep-footer">
                  <button type="button" className="btn btn-secondary" disabled={submitting} onClick={closeReport}>
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-report-submit="true"
                    disabled={submitting}
                  >
                    <FlagIcon size={15} />
                    <span>{submitting ? (ar ? 'جاري الإرسال...' : 'Submitting...') : (ar ? 'إرسال البلاغ' : 'Submit Report')}</span>
                  </button>
                </footer>
              </form>
            )}

            {/* STEP 3: POST-REPORT SAFETY CONFIRMATION (BLOCK USER + SUPPORT INBOX) */}
            {step === 'done' && (
              <>
                <div className="ym-rep-body">
                  <div className="ym-rep-done-hero">
                    <div className="ym-rep-done-check">
                      <CheckCircleIcon size={30} />
                    </div>
                    <h3>{ar ? 'شكرًا لإبلاغنا وحماية مجتمع يمنا' : 'Thank you for letting us know'}</h3>
                    <p>
                      {ar
                        ? 'تم استلام بلاغك بسرية تامة برقم مرجعي #' +
                          (submittedReport?.id ?? '') +
                          '. يمكنك متابعة حالته في أي وقت من صندوق الدعم.'
                        : `Your report #${submittedReport?.id ?? ''} has been received confidentially. You can track its status anytime in your Support Inbox.`}
                    </p>
                  </div>

                  <div className="ym-rep-safety-list">
                    {resolvedOwnerId && resolvedOwnerId !== currentUserId && (
                      <button
                        type="button"
                        className={`ym-rep-safety-action ${blockedOwnerDone ? 'is-done' : ''}`}
                        disabled={blockingBusy || blockedOwnerDone}
                        onClick={() => void handleInstantBlock()}
                      >
                        <span className="ym-rep-safety-icon danger">
                          <BanIcon size={18} />
                        </span>
                        <div className="ym-rep-reason-copy" style={{ flex: 1 }}>
                          <span className="ym-rep-reason-title" dir="auto">
                            {blockedOwnerDone
                              ? ar
                                ? `تم حظر ${resolvedOwnerName} بنجاح`
                                : `Blocked ${resolvedOwnerName}`
                              : ar
                                ? `حظر ${resolvedOwnerName}`
                                : `Block ${resolvedOwnerName}`}
                          </span>
                          <span className="ym-rep-reason-desc">
                            {blockedOwnerDone
                              ? ar
                                ? 'لن يتمكن من رؤية ملفك أو مراسلتك أو الظهور لك.'
                                : 'They can no longer view your profile, message you, or appear in your feed.'
                              : ar
                                ? 'امنع هذا الحساب فورًا من التواصل معك أو عرض منشوراته.'
                                : 'Immediately prevent this account from contacting you or appearing in your feed.'}
                          </span>
                        </div>
                      </button>
                    )}

                    <button
                      type="button"
                      className="ym-rep-safety-action"
                      onClick={() => {
                        closeReport();
                        openSupportInbox();
                      }}
                    >
                      <span className="ym-rep-safety-icon">
                        <ShieldIcon size={18} />
                      </span>
                      <div className="ym-rep-reason-copy" style={{ flex: 1 }}>
                        <span className="ym-rep-reason-title">
                          {ar ? 'متابعة بلاغاتي (صندوق الدعم)' : 'Track My Reports (Support Inbox)'}
                        </span>
                        <span className="ym-rep-reason-desc">
                          {ar
                            ? 'اطّلع على جميع بلاغاتك السابقة وقرارات فريق السلامة.'
                            : 'View all your submitted reports and Safety Team updates.'}
                        </span>
                      </div>
                    </button>
                  </div>
                </div>

                <footer className="ym-rep-footer">
                  <button type="button" className="btn btn-primary" onClick={closeReport}>
                    {ar ? 'تم' : 'Done'}
                  </button>
                </footer>
              </>
            )}
          </div>
        </div>
      )}

      {/* ====================================================================
       * 2. USER SUPPORT INBOX MODAL ("صندوق الدعم وبلاغاتي")
       * ==================================================================== */}
      {inboxOpen && (
        <div
          className="ym-rep-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ym-support-inbox-title"
          data-support-inbox-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInboxOpen(false);
          }}
        >
          <div className="ym-rep-modal is-wide">
            <header className="ym-rep-header">
              <h2 id="ym-support-inbox-title" className="ym-rep-header-title">
                <span className="ym-rep-header-icon">
                  <ShieldIcon size={17} />
                </span>
                <span>{ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox & My Reports'}</span>
              </h2>
              <button
                type="button"
                className="fb-circle-btn"
                aria-label={ar ? 'إغلاق' : 'Close'}
                onClick={() => setInboxOpen(false)}
              >
                <XIcon size={17} />
              </button>
            </header>

            <div className="ym-rep-body">
              {myReportsQuery.isPending ? (
                <div className="stack" style={{ gap: '0.65rem' }}>
                  <div className="ds-skel" style={{ height: 84, borderRadius: 12 }} />
                  <div className="ds-skel" style={{ height: 84, borderRadius: 12 }} />
                </div>
              ) : (myReportsQuery.data ?? []).length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--yamna-text-secondary)' }}>
                  <ShieldIcon size={34} />
                  <h3 style={{ margin: '0.6rem 0 0.3rem', color: 'var(--yamna-text)' }}>
                    {ar ? 'لا توجد بلاغات مُرسلة حتى الآن' : 'No reports submitted yet'}
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.88rem' }}>
                    {ar
                      ? 'عندما تبلغ عن أي منشور أو تعليق أو ريلز أو حساب مسيء، ستتمكن من متابعة حالة مراجعته هنا.'
                      : 'Whenever you report an abusive post, comment, Reel, story, or account, you can track its review here.'}
                  </p>
                </div>
              ) : (
                <div className="ym-mod-list">
                  {(myReportsQuery.data ?? []).map((rep) => (
                    <article key={rep.id} className={`ym-mod-card is-${rep.status}`}>
                      <div className="ym-mod-card-head">
                        <div className="ym-mod-badges">
                          <span className="ym-rep-target-badge">
                            {reportTargetLabel(rep.targetType, ar)} #{rep.targetId}
                          </span>
                          <span className={`ym-rep-status-pill ${rep.status}`}>
                            {reportStatusLabel(rep.status, ar)}
                          </span>
                        </div>
                        <span style={{ fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                          {formatRelativeTime(rep.createdAt, lang)}
                        </span>
                      </div>

                      <div style={{ fontSize: '0.88rem', fontWeight: 700 }}>
                        {reportReasonLabel(rep.reasonCode, ar)}
                      </div>

                      {rep.targetSnapshot && (
                        <div className="ym-mod-snapshot" dir="auto">
                          {rep.targetSnapshot}
                        </div>
                      )}

                      {rep.moderatorNote && (
                        <div className="ym-rep-assurance" style={{ marginTop: 0 }}>
                          <ShieldIcon size={16} />
                          <span dir="auto">
                            <strong>{ar ? 'رد فريق السلامة: ' : 'Safety Team note: '}</strong>
                            {rep.moderatorNote}
                          </span>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>

            <footer className="ym-rep-footer">
              <button type="button" className="btn btn-secondary" onClick={() => setInboxOpen(false)}>
                {ar ? 'إغلاق' : 'Close'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </ReportContext.Provider>
  );
}
