'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest, YamnaApiError } from '../lib/api';
import { DICT, Lang } from '../lib/i18n';
import {
  CheckCircleIcon,
  EyeIcon,
  EyeOffIcon,
  HelpCircleIcon,
  ShieldIcon,
  UsersIcon,
  XIcon,
} from './Icons';

export interface AuthUserSummary {
  id: string;
  fullName: string;
  username: string;
  accountStatus: string;
}

export interface FacebookAuthShellProps {
  lang: Lang;
  onAuthenticated: (accessToken: string, refreshToken: string) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
  onDevHints: (hints: Record<string, string> | null) => void;
}

type ModalMode = null | 'signup' | 'verify' | 'recover';

const MONTHS_AR = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function computeUtcAge(year: number, month: number, day: number): number {
  const now = new Date();
  let age = now.getUTCFullYear() - year;
  const m = now.getUTCMonth() + 1;
  const d = now.getUTCDate();
  if (m < month || (m === month && d < day)) {
    age -= 1;
  }
  return age;
}

function evaluatePassword(pw: string) {
  const hasLen = pw.length >= 10;
  const hasUpper = /[A-Z]/.test(pw);
  const hasLower = /[a-z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSymbol = /[^a-zA-Z0-9]/.test(pw);
  const score = [hasLen, hasUpper, hasLower, hasDigit].filter(Boolean).length;
  const tier: 'empty' | 'weak' | 'medium' | 'strong' =
    pw.length === 0 ? 'empty' : score <= 2 ? 'weak' : score === 3 ? 'medium' : 'strong';
  return {
    hasLen,
    hasUpper,
    hasLower,
    hasDigit,
    hasSymbol,
    score,
    tier,
    valid: hasLen && hasUpper && hasLower && hasDigit,
  };
}

export function FacebookAuthShell({
  lang,
  onAuthenticated,
  onFeedback,
  onDevHints,
}: FacebookAuthShellProps) {
  const ar = lang === 'ar';
  const t = DICT[lang];

  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<ModalMode>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalInfo, setModalInfo] = useState<string | null>(null);

  // Login card state
  const [loginId, setLoginId] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [showLoginPass, setShowLoginPass] = useState(false);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [loginTotp, setLoginTotp] = useState('');
  const [loginRecovery, setLoginRecovery] = useState('');

  // Facebook-exact Sign-Up modal state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPass, setRegPass] = useState('');
  const [showRegPass, setShowRegPass] = useState(false);

  const currentYear = useMemo(() => new Date().getUTCFullYear(), []);
  const years = useMemo(() => {
    const out: number[] = [];
    for (let y = currentYear; y >= 1920; y -= 1) out.push(y);
    return out;
  }, [currentYear]);

  const [dobYear, setDobYear] = useState<number>(1999);
  const [dobMonth, setDobMonth] = useState<number>(5);
  const [dobDay, setDobDay] = useState<number>(15);
  const [showDobHint, setShowDobHint] = useState(false);
  const [showGenderHint, setShowGenderHint] = useState(false);

  const [regGender, setRegGender] = useState<'female' | 'male' | 'unspecified'>('unspecified');
  const [regAcceptRules, setRegAcceptRules] = useState(false);

  // Verify modal state
  const [verTab, setVerTab] = useState<'email' | 'phone'>('email');
  const [verEmail, setVerEmail] = useState('');
  const [verEmailToken, setVerEmailToken] = useState('');
  const [verPhone, setVerPhone] = useState('');
  const [verPhoneOtp, setVerPhoneOtp] = useState('');
  const [localDevHints, setLocalDevHints] = useState<Record<string, string> | null>(null);

  // Recovery modal state
  const [recChannel, setRecChannel] = useState<'email' | 'phone'>('email');
  const [recTarget, setRecTarget] = useState('');
  const [recToken, setRecToken] = useState('');
  const [recNewPass, setRecNewPass] = useState('');
  const [showRecPass, setShowRecPass] = useState(false);

  // Keep day strictly valid whenever year or month changes (leap-year safe)
  const maxDay = daysInMonth(dobYear, dobMonth);
  useEffect(() => {
    if (dobDay > maxDay) {
      setDobDay(maxDay);
    }
  }, [dobDay, maxDay]);

  // Close modal with Escape key
  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setModal(null);
        setModalError(null);
        setModalInfo(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal]);

  const computedAge = computeUtcAge(dobYear, dobMonth, Math.min(dobDay, maxDay));
  const isAgeEligible = computedAge >= 18 && computedAge <= 130;
  const formattedBirthDate = `${dobYear}-${String(dobMonth).padStart(2, '0')}-${String(Math.min(dobDay, maxDay)).padStart(2, '0')}`;

  const pwCheck = evaluatePassword(regPass);
  const recPwCheck = evaluatePassword(recNewPass);
  const usernameValid = /^[a-zA-Z0-9_]{3,50}$/.test(regUsername.trim());
  const phoneValid = regPhone.trim() === '' || /^\+[1-9][0-9]{7,14}$/.test(regPhone.trim());
  const fullNameCombined = `${firstName.trim()} ${lastName.trim()}`.trim();

  const extractErr = (err: unknown): string => {
    if (err instanceof YamnaApiError) return `[${err.code}] ${err.localized(lang)}`;
    if (err instanceof Error) return err.message;
    return ar ? 'حدث خطأ غير متوقع.' : 'Unexpected error occurred.';
  };

  const openModal = (next: ModalMode) => {
    setModalError(null);
    setModalInfo(null);
    setModal(next);
  };

  const onLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, string> = { identifier: loginId.trim(), password: loginPass };
      if (loginTotp.trim()) payload.totpCode = loginTotp.trim();
      if (loginRecovery.trim()) payload.recoveryCode = loginRecovery.trim();

      const res = await apiRequest<{
        requiresTwoFactor: boolean;
        accessToken?: string;
        refreshToken?: string;
      }>('/auth/login', { method: 'POST', body: payload, lang });

      if (res.data.requiresTwoFactor) {
        setNeeds2fa(true);
        onFeedback(
          'success',
          ar
            ? 'المصادقة الثنائية مفعّلة: أدخل رمز تطبيق المصادقة أو رمز الاسترداد للمتابعة.'
            : '2FA is enabled: enter your authenticator code or a recovery code.',
        );
        return;
      }

      if (res.data.accessToken && res.data.refreshToken) {
        await onAuthenticated(res.data.accessToken, res.data.refreshToken);
        setNeeds2fa(false);
        setLoginTotp('');
        setLoginRecovery('');
        onFeedback('success', ar ? 'أهلًا بك في يمنا! تم تسجيل الدخول بنجاح.' : 'Welcome to YAMNA! Signed in.');
      }
    } catch (err) {
      onFeedback('error', extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setModalInfo(null);

    if (fullNameCombined.length < 2) {
      setModalError(ar ? 'يرجى إدخال الاسم الأول واسم العائلة.' : 'Please enter your first and last name.');
      return;
    }
    if (!usernameValid) {
      setModalError(
        ar
          ? 'اسم المستخدم يجب أن يكون 3 إلى 50 حرفًا إنجليزيًا أو رقمًا أو شرطة سفلية (_).'
          : 'Username must be 3-50 English letters, digits, or underscores.',
      );
      return;
    }
    if (!phoneValid) {
      setModalError(
        ar
          ? 'رقم الهاتف يجب أن يكون بالصيغة الدولية E.164 (مثال: +967771234567).'
          : 'Phone must follow E.164 international format (e.g. +967771234567).',
      );
      return;
    }
    if (!isAgeEligible) {
      setModalError(
        ar
          ? 'عذرًا، الحد الأدنى للعمر للتسجيل في منصة يمنا هو 18 سنة فأكثر.'
          : 'Sorry, you must be at least 18 years old to register on YAMNA.',
      );
      return;
    }
    if (!pwCheck.valid) {
      setModalError(
        ar
          ? 'كلمة المرور يجب أن تحتوي على 10 أحرف على الأقل مع حرف كبير وصغير ورقم.'
          : 'Password must be at least 10 characters with uppercase, lowercase, and a number.',
      );
      return;
    }
    if (!regAcceptRules) {
      setModalError(
        ar
          ? 'يلزم الموافقة على قواعد مجتمع يمنا (v1.0) وسياسة الخصوصية لإتمام التسجيل.'
          : 'You must accept YAMNA Community Rules (v1.0) and Privacy Policy.',
      );
      return;
    }

    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        fullName: fullNameCombined,
        username: regUsername.trim(),
        email: regEmail.trim(),
        password: regPass,
        birthDate: formattedBirthDate,
        preferredLanguage: lang,
        acceptRules: true,
      };
      if (regPhone.trim()) payload.phoneE164 = regPhone.trim();
      if (regGender !== 'unspecified') payload.gender = regGender;

      const res = await apiRequest<{ user: AuthUserSummary; devHints?: Record<string, string> }>('/auth/register', {
        method: 'POST',
        body: payload,
        lang,
      });

      setVerEmail(regEmail.trim());
      if (regPhone.trim()) setVerPhone(regPhone.trim());
      setVerTab('email');

      if (res.data.devHints) {
        setLocalDevHints(res.data.devHints);
        onDevHints(res.data.devHints);
        if (res.data.devHints.emailVerificationToken) {
          setVerEmailToken(res.data.devHints.emailVerificationToken);
        }
        if (res.data.devHints.phoneOtpCode) {
          setVerPhoneOtp(res.data.devHints.phoneOtpCode);
        }
      }

      setModalInfo(
        ar
          ? `تم إنشاء حساب @${res.data.user.username} بنجاح! أكمل تفعيل البريد أو الهاتف الآن لتفعيله.`
          : `Account @${res.data.user.username} created! Complete email or phone verification now.`,
      );
      setModal('verify');
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onConfirmEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ verified: boolean; user: AuthUserSummary }>('/auth/verify/email/confirm', {
        method: 'POST',
        body: { email: verEmail.trim(), token: verEmailToken.trim() },
        lang,
      });
      setLoginId(verEmail.trim());
      setModal(null);
      onDevHints(null);
      setLocalDevHints(null);
      onFeedback(
        'success',
        ar
          ? `تم توثيق البريد وتفعيل الحساب (${res.data.user.accountStatus}). يمكنك تسجيل الدخول الآن.`
          : `Email verified (${res.data.user.accountStatus}). You can now sign in.`,
      );
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onRequestEmail = async () => {
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ sent: boolean; devHints?: Record<string, string> }>('/auth/verify/email/request', {
        method: 'POST',
        body: { email: verEmail.trim() },
        lang,
      });
      if (res.data.devHints) {
        setLocalDevHints(res.data.devHints);
        onDevHints(res.data.devHints);
        if (res.data.devHints.emailVerificationToken) setVerEmailToken(res.data.devHints.emailVerificationToken);
      }
      setModalInfo(ar ? 'تم إصدار رمز تفعيل جديد للبريد الإلكتروني.' : 'New email verification token issued.');
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onConfirmPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ verified: boolean; user: AuthUserSummary }>('/auth/verify/phone/confirm', {
        method: 'POST',
        body: { phoneE164: verPhone.trim(), code: verPhoneOtp.trim() },
        lang,
      });
      setLoginId(verPhone.trim());
      setModal(null);
      onDevHints(null);
      setLocalDevHints(null);
      onFeedback(
        'success',
        ar
          ? `تم توثيق رقم الهاتف بنجاح (${res.data.user.accountStatus}). يمكنك تسجيل الدخول الآن.`
          : `Phone verified (${res.data.user.accountStatus}). You can now sign in.`,
      );
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onRequestPhoneOtp = async () => {
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ sent: boolean; devHints?: Record<string, string> }>('/auth/verify/phone/request', {
        method: 'POST',
        body: { phoneE164: verPhone.trim() },
        lang,
      });
      if (res.data.devHints) {
        setLocalDevHints(res.data.devHints);
        onDevHints(res.data.devHints);
        if (res.data.devHints.phoneOtpCode) setVerPhoneOtp(res.data.devHints.phoneOtpCode);
      }
      setModalInfo(
        ar ? 'تم إرسال رمز OTP جديد (6 أرقام) وإبطال الرمز السابق.' : 'New 6-digit OTP issued; previous code invalidated.',
      );
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ accepted: boolean; devHints?: Record<string, string> }>('/auth/password/forgot', {
        method: 'POST',
        body: { channel: recChannel, target: recTarget.trim() },
        lang,
      });
      if (res.data.devHints) {
        setLocalDevHints(res.data.devHints);
        onDevHints(res.data.devHints);
        if (res.data.devHints.passwordResetToken) setRecToken(res.data.devHints.passwordResetToken);
      }
      setModalInfo(
        ar
          ? 'إن كانت القناة موثّقة ومرتبطة بحساب، فقد أُرسل رمز الاستعادة إليها.'
          : 'If verified and linked to an account, a recovery token has been sent.',
      );
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  const onResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setModalInfo(null);
    setBusy(true);
    try {
      await apiRequest('/auth/password/reset', {
        method: 'POST',
        body: {
          channel: recChannel,
          target: recTarget.trim(),
          token: recToken.trim(),
          newPassword: recNewPass,
        },
        lang,
      });
      setLoginId(recTarget.trim());
      setModal(null);
      setRecToken('');
      setRecNewPass('');
      onFeedback(
        'success',
        ar
          ? 'تم تحديث كلمة المرور وإبطال جميع الجلسات السابقة. سجل دخولك الآن.'
          : 'Password updated and all prior sessions revoked. Sign in now.',
      );
    } catch (err) {
      setModalError(extractErr(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Mobile-First Auth Landing (Phones: Logo + Login Card Above Fold | Desktop: Facebook Split) */}
      <div className="fb-auth-page">
        {/* Compact Mobile-Only Brand Header (Visible < 900px right above Login Card) */}
        <div className="fb-auth-mobile-header" aria-hidden="true">
          <div className="fb-brand-display">{t.brand}</div>
          <p className="fb-brand-tagline">
            {ar
              ? 'تواصل مع مجتمعك اليمني بخصوصية وحرية وعدالة.'
              : 'Connect with Yemen with privacy, freedom & fairness.'}
          </p>
        </div>

        {/* Desktop Start Column / Mobile Below-Card Value Pillars */}
        <section className="fb-auth-brand-col">
          <div className="fb-desktop-brand-heading">
            <h1 className="fb-brand-display">{t.brand}</h1>
            <p className="fb-brand-tagline">
              {ar
                ? 'تساعدك يمنا على التواصل مع مجتمعك اليمني داخل الوطن وخارجه بخصوصية وحرية وعدالة.'
                : 'YAMNA helps you connect and share with the Yemeni community at home and abroad with privacy and fairness.'}
            </p>
          </div>

          <div className="hero-pillars">
            <div className="hero-pillar">
              <div className="hero-pillar-icon">
                <ShieldIcon size={18} />
              </div>
              <div className="hero-pillar-copy">
                <strong>{ar ? 'خصوصية حسب التصميم' : 'Privacy by Design'}</strong>
                <span>
                  {ar
                    ? 'لا تتبع جغرافي، حذف تلقائي لبيانات EXIF، وتحكم كامل بالجمهور.'
                    : 'Zero GPS tracking, automatic EXIF stripping, and strict audience controls.'}
                </span>
              </div>
            </div>
            <div className="hero-pillar">
              <div className="hero-pillar-icon">
                <UsersIcon size={18} />
              </div>
              <div className="hero-pillar-copy">
                <strong>{ar ? 'مجتمعات وصفحات وموجز' : 'Communities & Feed'}</strong>
                <span>
                  {ar
                    ? 'صداقة ومتابعة ومجموعات وصفحات وبحث عربي ذكي ورائج عادل.'
                    : 'Friends, groups, pages, Arabic-normalized search, and fair trending.'}
                </span>
              </div>
            </div>
            <div className="hero-pillar">
              <div
                className="hero-pillar-icon"
                style={{ backgroundColor: 'var(--yamna-accent-gold-soft)', color: 'var(--yamna-text-primary)' }}
              >
                <CheckCircleIcon size={18} />
              </div>
              <div className="hero-pillar-copy">
                <strong>{ar ? 'قواعد واضحة وحوكمة' : 'Transparent Governance'}</strong>
                <span>
                  {ar
                    ? 'إشراف بشري عادل يفهم لهجتك وحق اعتراض مستقل خلال 14 يومًا.'
                    : 'Dialect-aware human moderation and independent 14-day appeals.'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Mobile First Screen / Desktop End Column: Elevated Login Card */}
        <section className="fb-auth-card-col">
          <div className="fb-login-card">
            <form onSubmit={onLogin}>
              <div className="form-group">
                <input
                  className="input fb-input-lg"
                  dir={loginId ? 'auto' : undefined}
                  required
                  autoComplete="username"
                  placeholder={ar ? 'البريد الإلكتروني، اسم المستخدم، أو رقم الهاتف (+967...)' : 'Email, username, or phone number (+967...)'}
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                />
              </div>

              <div className="form-group">
                <div className="fb-pass-wrap">
                  <input
                    className="input fb-input-lg"
                    type={showLoginPass ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    style={{ paddingInlineEnd: '2.6rem' }}
                    placeholder={ar ? 'كلمة السر' : 'Password'}
                    value={loginPass}
                    onChange={(e) => setLoginPass(e.target.value)}
                  />
                  <button
                    type="button"
                    className="fb-pass-toggle"
                    onClick={() => setShowLoginPass((v) => !v)}
                    aria-label={showLoginPass ? 'Hide password' : 'Show password'}
                  >
                    {showLoginPass ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                  </button>
                </div>
              </div>

              {needs2fa && (
                <div className="alert alert-warn" style={{ marginBottom: '0.85rem' }}>
                  <div className="form-group" style={{ marginBottom: '0.55rem' }}>
                    <label>{t.totpCode}</label>
                    <input
                      className="input mono"
                      maxLength={6}
                      placeholder="123456"
                      value={loginTotp}
                      onChange={(e) => setLoginTotp(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>{t.recoveryCode}</label>
                    <input
                      className="input mono"
                      placeholder="ABCD-EFGH"
                      value={loginRecovery}
                      onChange={(e) => setLoginRecovery(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <button
                className="btn btn-primary btn-block fb-input-lg"
                style={{ fontSize: '1.05rem', fontWeight: 800 }}
                type="submit"
                disabled={busy}
              >
                {ar ? 'تسجيل الدخول' : 'Log In'}
              </button>
            </form>

            <div style={{ textAlign: 'center', marginTop: '0.85rem' }}>
              <button type="button" className="fb-link-btn" onClick={() => openModal('recover')}>
                {ar ? 'هل نسيت كلمة السر؟' : 'Forgotten password?'}
              </button>
            </div>

            <hr className="divider" style={{ marginBlock: '1rem' }} />

            <div style={{ textAlign: 'center' }}>
              <button
                type="button"
                className="btn fb-btn-create"
                onClick={() => openModal('signup')}
              >
                {ar ? 'إنشاء حساب جديد' : 'Create new account'}
              </button>
            </div>
          </div>

          {/* Facebook-Style Footnote Links Beneath Login Card */}
          <div style={{ textAlign: 'center', marginTop: '1rem', fontSize: '0.85rem', color: 'var(--yamna-text-secondary)' }}>
            <span>{ar ? 'هل لديك حساب بانتظار التفعيل؟ ' : 'Have an account pending verification? '}</span>
            <button
              type="button"
              className="fb-link-btn"
              style={{ padding: 0, fontSize: '0.85rem' }}
              onClick={() => openModal('verify')}
            >
              {ar ? 'تفعيل البريد أو رقم الهاتف (OTP)' : 'Verify email or phone OTP'}
            </button>
          </div>
        </section>
      </div>

      {/* =====================================================================
       * MODAL 1: Facebook-Exact "إنشاء حساب جديد" Registration Dialog
       * ===================================================================== */}
      {modal === 'signup' && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="yamna-signup-title"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) openModal(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2 id="yamna-signup-title">{ar ? 'إنشاء حساب في يمنا' : 'Sign Up for YAMNA'}</h2>
                <p>{ar ? 'الأمر سريع وسهل.' : "It's quick and easy."}</p>
              </div>
              <button
                type="button"
                className="fb-circle-btn"
                onClick={() => openModal(null)}
                aria-label={ar ? 'إغلاق' : 'Close'}
              >
                <XIcon size={17} />
              </button>
            </header>

            <div className="fb-signup-body">
              {modalError && <div className="alert alert-error">{modalError}</div>}

              <form onSubmit={onRegister}>
                {/* 1. Side-by-side First Name & Last Name (Facebook Pattern) */}
                <div className="fb-name-row" style={{ marginBottom: '0.7rem' }}>
                  <input
                    className="input"
                    required
                    placeholder={ar ? 'الاسم الأول' : 'First name'}
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                  />
                  <input
                    className="input"
                    required
                    placeholder={ar ? 'اسم العائلة' : 'Surname'}
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                  />
                </div>

                {/* 2. Unique @username Handle with Live Regex Feedback */}
                <div className="form-group" style={{ marginBottom: '0.7rem' }}>
                  <div style={{ position: 'relative' }}>
                    <input
                      className="input mono"
                      required
                      placeholder={ar ? 'اسم المستخدم الفريد (مثال: ahmed_sanaa)' : 'Unique username (e.g. ahmed_sanaa)'}
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                    />
                  </div>
                  {regUsername.trim().length > 0 && (
                    <div
                      style={{
                        marginTop: '0.25rem',
                        fontSize: '0.76rem',
                        color: usernameValid ? 'var(--yamna-success)' : 'var(--yamna-primary-dark)',
                        fontWeight: 600,
                      }}
                    >
                      {usernameValid
                        ? ar
                          ? `✓ المعرّف صالح: @${regUsername.trim()}`
                          : `✓ Valid handle: @${regUsername.trim()}`
                        : ar
                          ? 'استخدم 3–50 حرفًا إنجليزيًا أو رقمًا أو _ فقط.'
                          : 'Use 3–50 English letters, numbers, or _ only.'}
                    </div>
                  )}
                </div>

                {/* 3. Email + Optional E.164 Phone */}
                <div className="form-group" style={{ marginBottom: '0.7rem' }}>
                  <input
                    className="input"
                    type="email"
                    required
                    placeholder={ar ? 'البريد الإلكتروني' : 'Email address'}
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ marginBottom: '0.7rem' }}>
                  <input
                    className="input mono"
                    placeholder={ar ? 'رقم الهاتف الدولي (اختياري، مثال: +967771234567)' : 'Mobile number E.164 (optional, e.g. +967771234567)'}
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                  />
                  {regPhone.trim().length > 0 && !phoneValid && (
                    <div style={{ marginTop: '0.25rem', fontSize: '0.76rem', color: 'var(--yamna-primary-dark)', fontWeight: 600 }}>
                      {ar ? 'يجب أن يبدأ بـ + متبوعًا برمز الدولة والرقم (مثال: +967771234567).' : 'Must start with + country code (e.g. +967771234567).'}
                    </div>
                  )}
                </div>

                {/* 4. New Password + Eye Toggle + 4-Bar Strength Meter */}
                <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                  <div className="fb-pass-wrap">
                    <input
                      className="input"
                      type={showRegPass ? 'text' : 'password'}
                      required
                      minLength={10}
                      style={{ paddingInlineEnd: '2.5rem' }}
                      placeholder={ar ? 'كلمة السر الجديدة' : 'New password'}
                      value={regPass}
                      onChange={(e) => setRegPass(e.target.value)}
                    />
                    <button
                      type="button"
                      className="fb-pass-toggle"
                      onClick={() => setShowRegPass((v) => !v)}
                      aria-label={showRegPass ? 'Hide password' : 'Show password'}
                    >
                      {showRegPass ? <EyeOffIcon size={17} /> : <EyeIcon size={17} />}
                    </button>
                  </div>

                  {/* Live 4-Bar Password Strength Meter */}
                  <div className="fb-strength-bars" aria-label="Password strength">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`fb-strength-bar ${pwCheck.score >= step ? pwCheck.tier : ''}`}
                      />
                    ))}
                  </div>
                  <div className="row-inline" style={{ marginTop: '0.35rem', gap: '0.3rem' }}>
                    <span className={`badge ${pwCheck.hasLen ? 'badge-ok' : ''}`} style={{ fontSize: '0.7rem' }}>
                      {pwCheck.hasLen ? '✓' : '•'} {ar ? '10+ أحرف' : '10+ chars'}
                    </span>
                    <span className={`badge ${pwCheck.hasUpper ? 'badge-ok' : ''}`} style={{ fontSize: '0.7rem' }}>
                      {pwCheck.hasUpper ? '✓' : '•'} A–Z
                    </span>
                    <span className={`badge ${pwCheck.hasLower ? 'badge-ok' : ''}`} style={{ fontSize: '0.7rem' }}>
                      {pwCheck.hasLower ? '✓' : '•'} a–z
                    </span>
                    <span className={`badge ${pwCheck.hasDigit ? 'badge-ok' : ''}`} style={{ fontSize: '0.7rem' }}>
                      {pwCheck.hasDigit ? '✓' : '•'} 0–9
                    </span>
                  </div>
                </div>

                {/* 5. Facebook 3-Dropdown Date of Birth (Day / Month / Year) + ? Tooltip + Live 18+ Badge */}
                <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                  <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.3rem' }}>
                    <span className="fb-label-hint" style={{ marginBottom: 0 }}>
                      <span>{ar ? 'تاريخ الميلاد' : 'Date of birth'}</span>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '0.1rem', color: 'var(--yamna-text-secondary)' }}
                        onClick={() => setShowDobHint((v) => !v)}
                        title={ar ? 'لماذا نطلب تاريخ ميلادك؟' : 'Why do we ask for your date of birth?'}
                      >
                        <HelpCircleIcon size={14} />
                      </button>
                    </span>

                    <span className={`badge ${isAgeEligible ? 'badge-ok' : 'badge-primary'}`} style={{ fontSize: '0.72rem' }}>
                      {isAgeEligible
                        ? ar
                          ? `✓ مؤهل (${computedAge} سنة — +18)`
                          : `✓ Eligible (${computedAge} yrs — 18+)`
                        : ar
                          ? `✗ العمر ${computedAge} (يلزم +18)`
                          : `✗ Age ${computedAge} (18+ required)`}
                    </span>
                  </div>

                  {showDobHint && (
                    <div className="alert alert-warn" style={{ padding: '0.55rem 0.7rem', fontSize: '0.78rem', marginBottom: '0.45rem' }}>
                      {ar
                        ? 'تطلب يمنا تاريخ ميلادك للتحقق من استيفاء الحد الأدنى للعمر (18 سنة فأكثر). يُحفظ تاريخ ميلادك مخفيًا عن الآخرين افتراضيًا وفق سياسة الخصوصية (NFR-05).'
                        : 'YAMNA requires your date of birth to verify minimum age eligibility (18+). It is kept private by default under NFR-05.'}
                    </div>
                  )}

                  <div className="fb-dob-grid">
                    <select
                      className="select"
                      aria-label={ar ? 'اليوم' : 'Day'}
                      value={dobDay}
                      onChange={(e) => setDobDay(Number(e.target.value))}
                    >
                      {Array.from({ length: maxDay }, (_, idx) => idx + 1).map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>

                    <select
                      className="select"
                      aria-label={ar ? 'الشهر' : 'Month'}
                      value={dobMonth}
                      onChange={(e) => setDobMonth(Number(e.target.value))}
                    >
                      {(ar ? MONTHS_AR : MONTHS_EN).map((label, idx) => (
                        <option key={idx + 1} value={idx + 1}>
                          {label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="select"
                      aria-label={ar ? 'السنة' : 'Year'}
                      value={dobYear}
                      onChange={(e) => setDobYear(Number(e.target.value))}
                    >
                      {years.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 6. Facebook 3-Box Bordered Radio Gender Selector + ? Tooltip */}
                <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                  <div className="fb-label-hint">
                    <span>{ar ? 'الجنس' : 'Gender'}</span>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '0.1rem', color: 'var(--yamna-text-secondary)' }}
                      onClick={() => setShowGenderHint((v) => !v)}
                      title={ar ? 'معلومات الخصوصية للجنس' : 'Gender privacy info'}
                    >
                      <HelpCircleIcon size={14} />
                    </button>
                  </div>

                  {showGenderHint && (
                    <div className="alert alert-warn" style={{ padding: '0.55rem 0.7rem', fontSize: '0.78rem', marginBottom: '0.45rem' }}>
                      {ar
                        ? 'هذا الحقل اختياري بالكامل ويمكنك تغييره أو إخفاؤه لاحقًا في أي وقت من إعدادات الخصوصية.'
                        : 'Gender is completely optional and can be updated or hidden anytime from your privacy settings.'}
                    </div>
                  )}

                  <div className="fb-gender-grid">
                    {(
                      [
                        { value: 'female', label: ar ? 'أنثى' : 'Female' },
                        { value: 'male', label: ar ? 'ذكر' : 'Male' },
                        { value: 'unspecified', label: ar ? 'عدم التحديد' : 'Unspecified' },
                      ] as const
                    ).map((opt) => (
                      <label
                        key={opt.value}
                        className={`fb-gender-box ${regGender === opt.value ? 'selected' : ''}`}
                      >
                        <span>{opt.label}</span>
                        <input
                          type="radio"
                          name="yamna_gender"
                          value={opt.value}
                          checked={regGender === opt.value}
                          onChange={() => setRegGender(opt.value)}
                        />
                      </label>
                    ))}
                  </div>
                </div>

                {/* 7. Legal Disclosure & Explicit Rules Acceptance */}
                <p className="fb-legal-note">
                  {ar
                    ? 'بالنقر على "إنشاء الحساب"، يتم إنشاء حسابك بحالة (بانتظار التفعيل) حتى تؤكد بريدك الإلكتروني أو رقم هاتفك عبر OTP. لا تجمع يمنا بيانات موقعك الجغرافي ولا تعرض ملفاتك قبل التحقق.'
                    : 'By clicking Sign Up, your account is created in pending verification until you confirm your email or phone OTP. YAMNA collects zero GPS data and enforces strict privacy by default.'}
                </p>

                <label className="checkbox-row" style={{ margin: '0.5rem 0 0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={regAcceptRules}
                    onChange={(e) => setRegAcceptRules(e.target.checked)}
                  />
                  <span>{t.acceptRulesLabel}</span>
                </label>

                <button
                  className="btn fb-btn-create btn-block"
                  style={{ fontWeight: 800 }}
                  type="submit"
                  disabled={busy || !regAcceptRules || !isAgeEligible}
                >
                  {ar ? 'إنشاء حساب في يمنا' : 'Sign Up'}
                </button>
              </form>

              <div style={{ textAlign: 'center', marginTop: '0.75rem' }}>
                <button type="button" className="fb-link-btn" onClick={() => openModal(null)}>
                  {ar ? 'هل لديك حساب بالفعل؟ تسجيل الدخول' : 'Already have an account? Log In'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
       * MODAL 2: Email & Phone OTP Verification Dialog
       * ===================================================================== */}
      {modal === 'verify' && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) openModal(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{t.navVerify}</h2>
                <p>{ar ? 'أدخل رمز التفعيل لتنشيط حسابك والبدء فورًا.' : 'Enter your verification code to activate your account.'}</p>
              </div>
              <button
                type="button"
                className="fb-circle-btn"
                onClick={() => openModal(null)}
                aria-label={ar ? 'إغلاق' : 'Close'}
              >
                <XIcon size={17} />
              </button>
            </header>

            <div className="fb-signup-body">
              {modalError && <div className="alert alert-error">{modalError}</div>}
              {modalInfo && <div className="alert alert-success">{modalInfo}</div>}
              {localDevHints && (
                <div className="alert alert-warn">
                  <strong>{t.devHintNotice}</strong>
                  <div className="mono" style={{ marginTop: '0.35rem' }}>
                    {Object.entries(localDevHints).map(([k, v]) => (
                      <div key={k}>
                        {k}: <strong>{v}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="tabs">
                <button
                  type="button"
                  className={`tab-btn ${verTab === 'email' ? 'active' : ''}`}
                  onClick={() => setVerTab('email')}
                >
                  {ar ? 'تفعيل البريد الإلكتروني' : 'Email Verification'}
                </button>
                <button
                  type="button"
                  className={`tab-btn ${verTab === 'phone' ? 'active' : ''}`}
                  onClick={() => setVerTab('phone')}
                >
                  {ar ? 'تفعيل الهاتف (OTP)' : 'Phone OTP (6 digits)'}
                </button>
              </div>

              {verTab === 'email' ? (
                <form onSubmit={onConfirmEmail}>
                  <div className="form-group">
                    <label>{t.email}</label>
                    <input
                      className="input"
                      type="email"
                      required
                      value={verEmail}
                      onChange={(e) => setVerEmail(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label>{t.verificationToken}</label>
                    <input
                      className="input mono"
                      required
                      value={verEmailToken}
                      onChange={(e) => setVerEmailToken(e.target.value)}
                    />
                  </div>
                  <div className="row-inline">
                    <button className="btn btn-primary" type="submit" disabled={busy}>
                      {t.confirmBtn}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      disabled={busy || !verEmail.trim()}
                      onClick={onRequestEmail}
                    >
                      {t.resendEmailBtn}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={onConfirmPhone}>
                  <div className="form-group">
                    <label>{t.phoneOptional}</label>
                    <input
                      className="input mono"
                      required
                      placeholder="+967771234567"
                      value={verPhone}
                      onChange={(e) => setVerPhone(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label>{t.otpCode}</label>
                    <input
                      className="input mono"
                      required
                      maxLength={6}
                      placeholder="123456"
                      value={verPhoneOtp}
                      onChange={(e) => setVerPhoneOtp(e.target.value)}
                    />
                  </div>
                  <div className="row-inline">
                    <button className="btn btn-primary" type="submit" disabled={busy}>
                      {t.confirmBtn}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      disabled={busy || !verPhone.trim()}
                      onClick={onRequestPhoneOtp}
                    >
                      {t.resendOtpBtn}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
       * MODAL 3: Verified-Channel Password Recovery Dialog
       * ===================================================================== */}
      {modal === 'recover' && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) openModal(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{t.navRecover}</h2>
                <p>{ar ? 'عبر البريد أو الهاتف الموثّق فقط (مع إبطال كافة الجلسات).' : 'Via verified email or phone only (revokes all sessions).'}</p>
              </div>
              <button
                type="button"
                className="fb-circle-btn"
                onClick={() => openModal(null)}
                aria-label={ar ? 'إغلاق' : 'Close'}
              >
                <XIcon size={17} />
              </button>
            </header>

            <div className="fb-signup-body">
              {modalError && <div className="alert alert-error">{modalError}</div>}
              {modalInfo && <div className="alert alert-success">{modalInfo}</div>}
              {localDevHints && (
                <div className="alert alert-warn">
                  <strong>{t.devHintNotice}</strong>
                  <div className="mono" style={{ marginTop: '0.35rem' }}>
                    {Object.entries(localDevHints).map(([k, v]) => (
                      <div key={k}>
                        {k}: <strong>{v}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <form onSubmit={onForgotPassword}>
                <div className="row-inline" style={{ alignItems: 'stretch', marginBottom: '0.7rem' }}>
                  <select
                    className="select"
                    style={{ width: 'auto', minWidth: 130 }}
                    value={recChannel}
                    onChange={(e) => setRecChannel(e.target.value as 'email' | 'phone')}
                  >
                    <option value="email">{t.channelEmail}</option>
                    <option value="phone">{t.channelPhone}</option>
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    required
                    placeholder={recChannel === 'email' ? 'name@example.com' : '+967771234567'}
                    value={recTarget}
                    onChange={(e) => setRecTarget(e.target.value)}
                  />
                </div>
                <button className="btn btn-secondary btn-block" type="submit" disabled={busy}>
                  {t.sendResetBtn}
                </button>
              </form>

              <hr className="divider" />

              <form onSubmit={onResetPassword}>
                <div className="form-group">
                  <label>{t.verificationToken}</label>
                  <input
                    className="input mono"
                    required
                    value={recToken}
                    onChange={(e) => setRecToken(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>{t.newPassword}</label>
                  <div className="fb-pass-wrap">
                    <input
                      className="input"
                      type={showRecPass ? 'text' : 'password'}
                      required
                      minLength={10}
                      style={{ paddingInlineEnd: '2.5rem' }}
                      value={recNewPass}
                      onChange={(e) => setRecNewPass(e.target.value)}
                    />
                    <button
                      type="button"
                      className="fb-pass-toggle"
                      onClick={() => setShowRecPass((v) => !v)}
                    >
                      {showRecPass ? <EyeOffIcon size={17} /> : <EyeIcon size={17} />}
                    </button>
                  </div>
                  <div className="fb-strength-bars">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`fb-strength-bar ${recPwCheck.score >= step ? recPwCheck.tier : ''}`}
                      />
                    ))}
                  </div>
                </div>
                <button className="btn btn-primary btn-block" type="submit" disabled={busy || !recPwCheck.valid}>
                  {t.resetPassBtn}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
