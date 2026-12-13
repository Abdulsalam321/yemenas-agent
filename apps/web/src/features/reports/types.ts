export type ReportTargetType =
  | 'post'
  | 'comment'
  | 'reel'
  | 'reel_comment'
  | 'story'
  | 'user'
  | 'group';

export type ReportReasonCode =
  | 'harassment'
  | 'hate_speech'
  | 'spam'
  | 'nudity_violence'
  | 'misinformation'
  | 'impersonation'
  | 'scam_fraud'
  | 'copyright'
  | 'self_harm'
  | 'other';

export type ReportStatus =
  | 'open'
  | 'in_review'
  | 'resolved_removed'
  | 'resolved_warned'
  | 'dismissed';

export interface ReportTargetInput {
  targetType: ReportTargetType;
  targetId: string;
  targetOwnerId?: string | null;
  targetOwnerName?: string | null;
  targetOwnerUsername?: string | null;
  targetPreview?: string | null;
}

export interface ContentReportUserRef {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
}

export interface ContentReportDto {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  targetSnapshot: string | null;
  reasonCode: ReportReasonCode;
  details: string | null;
  status: ReportStatus;
  moderatorNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reporter: ContentReportUserRef;
  targetOwner: ContentReportUserRef | null;
  moderator: ContentReportUserRef | null;
}

export interface ModerationQueueSummaryDto {
  items: ContentReportDto[];
  counts: {
    open: number;
    inReview: number;
    resolvedRemoved: number;
    resolvedWarned: number;
    dismissed: number;
    total: number;
  };
}

export interface ReportReasonMeta {
  code: ReportReasonCode;
  titleAr: string;
  titleEn: string;
  descAr: string;
  descEn: string;
}

export const REPORT_REASONS: ReportReasonMeta[] = [
  {
    code: 'harassment',
    titleAr: 'مضايقة أو تنمّر أو إساءة لفظية',
    titleEn: 'Harassment, bullying, or verbal abuse',
    descAr: 'استهداف شخص أو شتمه أو تهديده أو التحرش به.',
    descEn: 'Targeting, insulting, threatening, or harassing someone.',
  },
  {
    code: 'hate_speech',
    titleAr: 'خطاب كراهية أو تحريض',
    titleEn: 'Hate speech or incitement',
    descAr: 'إساءة طائفية أو قبلية أو عنصرية أو تحريض على الكراهية.',
    descEn: 'Sectarian, tribal, racist abuse or incitement to hatred.',
  },
  {
    code: 'nudity_violence',
    titleAr: 'عنف أو محتوى غير لائق وخادش للحياء',
    titleEn: 'Violence, graphic, or inappropriate content',
    descAr: 'مشاهد عنيفة أو دموية أو محتوى إباحي أو غير لائق.',
    descEn: 'Graphic violence, nudity, or explicit inappropriate material.',
  },
  {
    code: 'spam',
    titleAr: 'محتوى مزعج أو إعلانات عشوائية (سبام)',
    titleEn: 'Spam or unwanted commercial content',
    descAr: 'روابط متكررة أو ترويج مضلل أو رسائل مزعجة.',
    descEn: 'Repetitive links, misleading promotions, or junk messages.',
  },
  {
    code: 'scam_fraud',
    titleAr: 'احتيال أو نصب مالي أو روابط تصيّد',
    titleEn: 'Scam, fraud, or phishing',
    descAr: 'محاولة خداع المستخدمين ماليًا أو سرقة بياناتهم.',
    descEn: 'Attempting to deceive users financially or steal credentials.',
  },
  {
    code: 'misinformation',
    titleAr: 'معلومات مضللة أو أخبار مفبركة',
    titleEn: 'False information or misinformation',
    descAr: 'إشاعات خطيرة أو تضليل صحي أو أمني مقصود.',
    descEn: 'Harmful rumors or deliberately fabricated news.',
  },
  {
    code: 'impersonation',
    titleAr: 'انتحال شخصية أو حساب مزيف',
    titleEn: 'Impersonation or fake identity',
    descAr: 'التظاهر بأنه شخص آخر أو جهة رسمية دون إذن.',
    descEn: 'Pretending to be another person or official entity.',
  },
  {
    code: 'self_harm',
    titleAr: 'إيذاء النفس أو محتوى خطير',
    titleEn: 'Self-harm or dangerous behavior',
    descAr: 'تشجيع على إيذاء النفس أو أنشطة خطيرة على السلامة.',
    descEn: 'Encouraging self-injury or life-threatening acts.',
  },
  {
    code: 'copyright',
    titleAr: 'انتهاك حقوق الملكية الفكرية',
    titleEn: 'Intellectual property violation',
    descAr: 'إعادة نشر محتوى محمي بالحقوق دون تصريح.',
    descEn: 'Unauthorized use of copyrighted material.',
  },
  {
    code: 'other',
    titleAr: 'مخالفة أخرى لمعايير مجتمع يمنا',
    titleEn: 'Something else violating YAMNA standards',
    descAr: 'أي محتوى مسيء آخر ترغب في إرساله لفريق المراجعة.',
    descEn: 'Any other abusive content you want our safety team to review.',
  },
];

export function reportTargetLabel(type: ReportTargetType, ar: boolean): string {
  switch (type) {
    case 'post':
      return ar ? 'منشور' : 'Post';
    case 'comment':
      return ar ? 'تعليق' : 'Comment';
    case 'reel':
      return ar ? 'فيديو ريلز' : 'Reel';
    case 'reel_comment':
      return ar ? 'تعليق ريلز' : 'Reel Comment';
    case 'story':
      return ar ? 'قصة' : 'Story';
    case 'user':
      return ar ? 'حساب شخصي' : 'Profile';
    case 'group':
      return ar ? 'مجموعة' : 'Group';
    default:
      return ar ? 'محتوى' : 'Content';
  }
}

export function reportReasonLabel(code: ReportReasonCode, ar: boolean): string {
  const found = REPORT_REASONS.find((r) => r.code === code);
  if (!found) return code;
  return ar ? found.titleAr : found.titleEn;
}

export function reportStatusLabel(status: ReportStatus, ar: boolean): string {
  switch (status) {
    case 'open':
      return ar ? 'قيد الانتظار' : 'Open';
    case 'in_review':
      return ar ? 'قيد المراجعة' : 'In Review';
    case 'resolved_removed':
      return ar ? 'تمت إزالة المحتوى' : 'Content Removed';
    case 'resolved_warned':
      return ar ? 'تم توجيه تحذير' : 'Warning Issued';
    case 'dismissed':
      return ar ? 'تم الإغلاق' : 'Dismissed';
    default:
      return status;
  }
}
