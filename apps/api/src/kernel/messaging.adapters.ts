import { Injectable } from '@nestjs/common';

export interface OutboundSmsMessage {
  toPhoneE164: string;
  code: string;
  purpose: 'phone_otp' | 'password_reset';
  sentAt: string;
}

export interface OutboundEmailMessage {
  toEmail: string;
  subject: string;
  token: string;
  purpose: 'email_verify' | 'password_reset' | 'security_alert';
  sentAt: string;
}

export interface SmsAdapter {
  sendOtp(toPhoneE164: string, code: string, purpose: 'phone_otp' | 'password_reset'): Promise<void>;
}

export interface EmailAdapter {
  sendTransactional(
    toEmail: string,
    subject: string,
    token: string,
    purpose: 'email_verify' | 'password_reset' | 'security_alert',
  ): Promise<void>;
}

/**
 * Pluggable channel adapter service.
 * In production, swap underlying providers (local Yemeni SMS gateway / international SMS / SMTP/SES)
 * without changing any Identity business logic.
 * In dev/test, captures dispatched payloads in-memory for deterministic automated testing.
 */
@Injectable()
export class NotificationChannelService implements SmsAdapter, EmailAdapter {
  public readonly sentSms: OutboundSmsMessage[] = [];
  public readonly sentEmails: OutboundEmailMessage[] = [];

  async sendOtp(toPhoneE164: string, code: string, purpose: 'phone_otp' | 'password_reset'): Promise<void> {
    this.sentSms.push({
      toPhoneE164,
      code,
      purpose,
      sentAt: new Date().toISOString(),
    });
  }

  async sendTransactional(
    toEmail: string,
    subject: string,
    token: string,
    purpose: 'email_verify' | 'password_reset' | 'security_alert',
  ): Promise<void> {
    this.sentEmails.push({
      toEmail,
      subject,
      token,
      purpose,
      sentAt: new Date().toISOString(),
    });
  }

  getLatestSms(phoneE164: string, purpose?: OutboundSmsMessage['purpose']): OutboundSmsMessage | undefined {
    for (let i = this.sentSms.length - 1; i >= 0; i--) {
      const m = this.sentSms[i];
      if (m.toPhoneE164 === phoneE164 && (!purpose || m.purpose === purpose)) {
        return m;
      }
    }
    return undefined;
  }

  getLatestEmail(email: string, purpose?: OutboundEmailMessage['purpose']): OutboundEmailMessage | undefined {
    const normalized = email.toLowerCase();
    for (let i = this.sentEmails.length - 1; i >= 0; i--) {
      const m = this.sentEmails[i];
      if (m.toEmail.toLowerCase() === normalized && (!purpose || m.purpose === purpose)) {
        return m;
      }
    }
    return undefined;
  }

  clearCaptured(): void {
    this.sentSms.length = 0;
    this.sentEmails.length = 0;
  }
}
