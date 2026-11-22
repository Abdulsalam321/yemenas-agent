# منصة يمنا — YAMNA Social Networking Platform

منصة تواصل اجتماعي يمنية مستقلة مبنية وفق معمارية **Strict Modular Monolith** (TypeScript / NestJS / PostgreSQL / Next.js) مع نظام صلاحيات مركزي، وحماية أمنية وخصوصية حسب التصميم، وسجل تدقيق غير قابل للتعديل.

## الوثائق الهندسية المرجعية
- [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) — البنية المعمارية، خريطة الأنظمة الـ 16 والتبعيات، وخطة الإصدارات (R1–R6).
- [DATABASE_DESIGN.md](DATABASE_DESIGN.md) — تصميم قاعدة البيانات المركزية في PostgreSQL (47 جدولًا مع القيود والفهارس).
- [BUSINESS_RULES.md](BUSINESS_RULES.md) — قواعد العمل التفصيلية وحالات الأنظمة.
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) — نموذج التهديدات، المعايير التشفيرية، ومحرك الصلاحيات الخماسي.
- [API_DOCUMENTATION.md](API_DOCUMENTATION.md) — توثيق واجهات REST API (`/api/v1`).
- [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md) — سجل القرارات الهندسية ومعالجة التعارضات (ADRs).
- [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) — الحالة الحية للتنفيذ حسب الإصدارات.
- [TESTING_REPORT.md](TESTING_REPORT.md) — تقرير نتائج الاختبارات الفعلية والأداء.

## التشغيل السريع (Local Development)

```bash
# 1) تثبيت الاعتماديات
npm install

# 2) نسخ إعدادات البيئة
copy .env.example .env

# 3) تشغيل الخلفية البرمجية (http://localhost:4000/api/v1)
npm run dev:api

# 4) تشغيل الواجهة الأمامية ولوحة الإدارة (http://localhost:3000)
npm run dev:web
```

> يعمل المشروع محليًا على **PostgreSQL مدمج حقيقي (PGlite)** دون الحاجة لخادم خارجي، وعند النشر الإنتاجي يُضبط `DATABASE_DRIVER=pg` و`DATABASE_URL=postgresql://...` للاتصال مباشرة بخادم PostgreSQL بنفس ترحيلات SQL دون أي تعديل.

## أوامر الفحص والبناء والاختبار

```bash
npm run typecheck     # فحص الأنواع لجميع الحزم (shared + api + web)
npm run build:api     # بناء الخلفية للإنتاج
npm run build:web     # بناء واجهة Next.js للإنتاج
npm run test:api      # اختبارات الوحدة، قيود PostgreSQL، التكامل، الأمان، والصلاحيات السلبية (R1 + R2)
npm run test:perf     # اختبار الأداء المتزامن للوحدة R1 (p50 / p95 / p99 وفق NFR-06)
npm run test:perf:r2  # اختبار الأداء المتزامن للوحدة R2 (ReBAC + الرسم الاجتماعي)
```

### حساب مدير النظام الأعلى الافتراضي للتطوير المحلي (`.env.example`)
- **البريد:** `admin@yamna.ye`
- **كلمة المرور:** `YamnaRoot#2026!`
- **رابط الواجهة الأمامية:** http://localhost:3000
- **رابط الخلفية البرمجية:** http://localhost:4000/api/v1/health
