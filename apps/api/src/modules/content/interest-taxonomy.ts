import { normalizeArabic } from '../../kernel/text';

export interface InterestTopicDefinition {
  slug: string;
  ar: string;
  en: string;
  emoji: string;
  keywords: readonly string[];
}

export const INTEREST_TOPICS: readonly InterestTopicDefinition[] = [
  {
    slug: 'tech',
    ar: 'التقنية والبرمجة',
    en: 'Tech & Coding',
    emoji: '💻',
    keywords: [
      'تقني', 'تقنيه', 'برمج', 'مبرمج', 'ذكاء اصطناعي', 'كود', 'مطور', 'ويب',
      'تطبيق', 'امن سيبراني', 'امني', 'بيانات', 'شبكات', 'سحاب', 'تحقق بخطوتين',
      'كلمه المرور', 'خادم', 'قواعد البيانات', 'typescript', 'javascript', 'react',
      'next', 'node', 'python', 'flutter', 'ai', 'api', 'backend', 'frontend', '2fa',
    ],
  },
  {
    slug: 'heritage',
    ar: 'المدن والتراث اليمني',
    en: 'Yemen & Heritage',
    emoji: '🏛️',
    keywords: [
      'صنعاء', 'عدن', 'سقطري', 'حضرموت', 'شبام', 'تعز', 'مارب', 'جبل صبر',
      'قمري', 'تراث', 'تاريخ', 'سياح', 'معمار', 'المكلا', 'ذمار', 'الحديده',
      'اللواء الاخضر', 'دم الاخوين', 'قلنسيه', 'صيره', 'ابين', 'مهره', 'حوف',
      'ناطحات سحاب', 'مدرجات', 'اليم', 'يمني', 'صنعاء القديمه', 'مسافر',
    ],
  },
  {
    slug: 'coffee',
    ar: 'القهوة اليمنية',
    en: 'Yemeni Coffee',
    emoji: '☕',
    keywords: [
      'قهوه', 'بن', 'قشر', 'موكا', 'حراز', 'يافع', 'اسبريسو', 'v60', 'فنجان',
      'شاي عدني', 'محمص', 'مقاهي', 'مقطره', 'الصباح مثل فنجان',
    ],
  },
  {
    slug: 'business',
    ar: 'ريادة الأعمال والتطوير',
    en: 'Business & Growth',
    emoji: '🚀',
    keywords: [
      'رياد', 'مشروع', 'العمل الحر', 'freelanc', 'اولويات', 'انتاجي', 'استثمار',
      'تسويق', 'شركات', 'مالي', 'استمراريه', 'عميل', 'فريق', 'مهني', 'نجاح',
      'مهام', 'تنظيم', 'شغف', 'اهداف', 'انجاز', 'تجاره',
    ],
  },
  {
    slug: 'culture',
    ar: 'الأدب والثقافة والشعر',
    en: 'Culture & Poetry',
    emoji: '📜',
    keywords: [
      'شعر', 'ادب', 'بردوني', 'مقالح', 'زبيري', 'قصيد', 'حكمه', 'لغه عربيه',
      'بلاغه', 'كلمه طيبه', 'عزائم', 'مكارم', 'حضاره', 'تعبير', 'كاتب', 'نحو',
    ],
  },
  {
    slug: 'sports',
    ar: 'الرياضة والصحة',
    en: 'Sports & Health',
    emoji: '⚽',
    keywords: [
      'رياض', 'كره قدم', 'مشي', 'جري', 'لياق', 'صح', 'نوم', 'عسل', 'سدر',
      'تغذيه', 'كيلومتر', 'مباراه', 'مناعه', 'طاقه', 'شاشه الكمبيوتر', 'ماء',
    ],
  },
  {
    slug: 'art',
    ar: 'التصوير والفنون',
    en: 'Art & Photography',
    emoji: '🎨',
    keywords: [
      'تصوير', 'مصور', 'عدس', 'غروب', 'لوحه فنيه', 'رسام', 'فنان', 'خط المسند',
      'مسند', 'موسيقي', 'اغني', 'صنعانيه', 'لحجيه', 'ابداع', 'هوايه', 'كاميرا',
      'هويات بصريه', 'تصميم', 'تطريز',
    ],
  },
  {
    slug: 'education',
    ar: 'القراءة والتعليم',
    en: 'Reading & Learning',
    emoji: '📖',
    keywords: [
      'كتاب', 'قراءه', 'عادات ذريه', 'تعلم', 'جامع', 'طالب', 'تخرج', 'منح',
      'نادي قراءه', 'لغه جديده', 'دراسه', 'معرفه', 'portfolio', 'معرض اعمال',
      'علوم الحاسوب', 'مصادر',
    ],
  },
  {
    slug: 'community',
    ar: 'المجتمع والمبادرات',
    en: 'Community & Life',
    emoji: '🤝',
    keywords: [
      'جمعه مباركه', 'عائل', 'مبادره', 'تطوع', 'تشجير', 'مغترب', 'تكافل',
      'مجتمع', 'بر الوالدين', 'صله الرحم', 'اصدقاء', 'شكر', 'مطر', 'مساء',
      'تفاعلي', 'نقاش', 'تعليقات', 'سوال', 'اهلا بالجميع',
    ],
  },
  {
    slug: 'video_live',
    ar: 'الفيديو والبث المباشر',
    en: 'Video & Live',
    emoji: '🎬',
    keywords: [
      'بث مباشر', 'فيديو', 'ريلز', 'مقطع', 'بودكاست', 'صوتي', 'مشاركه ريلز', 'live',
    ],
  },
] as const;

export const INTEREST_TOPIC_BY_SLUG: Record<string, InterestTopicDefinition> = Object.fromEntries(
  INTEREST_TOPICS.map((t) => [t.slug, t]),
);

export const VALID_INTEREST_SLUGS = new Set(INTEREST_TOPICS.map((t) => t.slug));

const NORMALIZED_TOPIC_KEYWORDS: Array<{ slug: string; keywords: string[] }> = INTEREST_TOPICS.map((t) => ({
  slug: t.slug,
  keywords: t.keywords.map((kw) => normalizeArabic(kw)),
}));

export function classifyPostTopics(input: {
  bodyText?: string | null;
  bodyNormalizedAr?: string | null;
  locationTag?: string | null;
  feelingTag?: string | null;
  hasVideo?: boolean;
  isLiveAnnouncement?: boolean;
}): string[] {
  const haystack = [
    input.bodyNormalizedAr ? input.bodyNormalizedAr.toLowerCase() : normalizeArabic(input.bodyText ?? ''),
    normalizeArabic(input.locationTag ?? ''),
    normalizeArabic(input.feelingTag ?? ''),
  ]
    .filter(Boolean)
    .join(' ');

  const scored: Array<{ slug: string; hits: number }> = [];

  for (const topic of NORMALIZED_TOPIC_KEYWORDS) {
    let hits = 0;
    for (const kw of topic.keywords) {
      if (kw.length > 0 && haystack.includes(kw)) {
        hits += kw.length >= 6 ? 2 : 1;
      }
    }
    if (topic.slug === 'video_live' && (input.hasVideo || input.isLiveAnnouncement)) {
      hits += 2;
    }
    if (hits > 0) {
      scored.push({ slug: topic.slug, hits });
    }
  }

  scored.sort((a, b) => b.hits - a.hits);
  return scored.slice(0, 3).map((s) => s.slug);
}
