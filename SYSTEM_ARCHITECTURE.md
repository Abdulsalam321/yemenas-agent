# البنية المعمارية الشاملة لمنصة يمنا (YAMNA — System Architecture)

> **الإصدار:** 1.0  
> **آخر تحديث:** 2026-11-19  
> **النمط المعماري:** تطبيق موحد مقسَّم إلى وحدات صارمة الحدود (**Strict Modular Monolith**) مع بنية متعددة الحزم (**Monorepo**)، قابل للتفكيك التدريجي إلى خدمات مستقلة عند تحقق أحمال مقاسة.

---

## 1. القرار المعماري الجوهري: لماذا Modular Monolith وليس Microservices؟

| معيار التقييم | Strict Modular Monolith (المختار) | Microservices |
|---|---|---|
| **اتساق البيانات والمعاملات (ACID)** | معاملات ذرية مباشرة في PostgreSQL (مثال: قبول صداقة + إنشاء متابعة متبادلة، أو حظر + حذف الصداقة والمتابعات والطلبات، أو قيود المحاسبة المزدوجة). | يتطلب Sagas وOutbox وتعقيدًا هائلًا للاتساق النهائي. |
| **التحقق المركزي من الصلاحيات (ReBAC + RBAC)** | استدعاء داخلي بزمن أجزاء من الملّي ثانية دون قفزات شبكية (Network Hops). | تضخم زمن الاستجابة وخطر عدم اتساق حالة الحظر والخصوصية. |
| **كلفة البنية التحتية والتشغيل** | خادم واحد أو عقدتان متكررتان مع PostgreSQL وRedis (متوافق مع ميزانية الإطلاق ومرجع Newman [17]). | يتطلب Orchestrator وService Mesh ومراقبة موزعة بتكلفة باهظة. |
| **قابلية التوسع المستقبلية** | كل وحدة تتواصل عبر واجهات برمجية داخلية وأحداث نطاق (Domain Events)، مما يسمح باستخراج وحدات ثقيلة (مثل Media أو Messaging أو Ads) لاحقًا دون إعادة كتابة المنطق. | توسع مستقل مبكر على حساب سرعة التطوير وجودته. |

**قاعدة حدود الوحدات (Module Boundary Rule):**
- لا يجوز لأي وحدة القراءة أو الكتابة مباشرةً في جداول وحدة أخرى إلا عبر خدمة الواجهة العامة للوحدة (`Public Facade`) أو الاستعلامات الموحّدة في محرك الصلاحيات/الموجز، مع تواصل غير متزامن عبر `DomainEventBus`.

---

## 2. خريطة الأنظمة والتبعيات (System Map & Dependency Graph)

تتكون منصة YAMNA من **16 نظامًا مترابطًا** مرتبة في **6 طبقات تبعية هندسية** (لا يجوز تنفيذ أي طبقة قبل اكتمال الطبقات التي تعتمد عليها):

```mermaid
flowchart TD
    subgraph L0["الطبقة 0: النواة المشتركة (Shared Kernel & Platform Infra)"]
        K_CFG["Config, Logger, Errors, i18n RTL/LTR"]
        K_DB["PostgreSQL Engine + Migrations + Transactions"]
        K_SEC["Crypto (Argon2id, HMAC, AES-GCM) + Rate Limiter"]
        K_EVT["Domain Event Bus + Job Queue Adapter + Cache Adapter"]
        K_AUD["Immutable Audit Log Kernel"]
    end

    subgraph L1["الطبقة 1: الهوية والأمان والصلاحيات (Release R1)"]
        M_ID["1. Identity & Auth (Accounts, OTP, Email, JWT Rotation, 2FA, Lifecycle)"]
        M_RBAC["2. Central Authorization Kernel (RBAC + Resource Roles + Policy Engine)"]
    end

    subgraph L2["الطبقة 2: الملفات والرسم الاجتماعي والخصوصية (Release R2)"]
        M_PROF["3. Profiles & Privacy Settings"]
        M_GRAPH["4. Social Graph (Friendships, Follows, Bilateral Blocks)"]
        M_REBAC["5. ReBAC Visibility Resolver (Integrates into Central Policy Engine)"]
    end

    subgraph L3["الطبقة 3: المحتوى والوسائط والموجز (Release R3)"]
        M_MEDIA["6. Media Pipeline (S3 Adapter, Compression, EXIF Strip, Video Validation)"]
        M_POST["7. Posts, Comments, Reactions & Shares"]
        M_FEED["8. Feed Engine (Pluggable: Chronological -> Hybrid Ranking)"]
    end

    subgraph L4["الطبقة 4: المجتمعات والبحث والإشعارات (Release R4)"]
        M_GRP["9. Groups (Public/Private, Memberships, Roles)"]
        M_PAG["10. Pages (Multi-Admin, Followers)"]
        M_SRCH["11. Arabic-Normalized Search & Anti-Manipulation Trending"]
        M_NOTIF["12. Notification Engine (In-App + FCM Push + Email + Preferences)"]
    end

    subgraph L5["الطبقة 5: الحوكمة والإشراف والإدارة (Release R5)"]
        M_MOD["13. Hybrid Moderation, Community Rules, Appeals & Admin Console"]
    end

    subgraph L6["الطبقة 6: التنافسية الإنتاجية (Release R6 — Facebook Parity)"]
        M_MSG["14. Real-Time Messaging & Presence (WebSockets + DMs + Groups)"]
        M_STR["15. Ephemeral Stories (24h TTL + Viewers)"]
        M_ANL["16a. Privacy-Preserving Analytics & Insights"]
        M_ADS["16b. Contextual Ads Platform (No Geo-Tracking)"]
        M_MON["16c. Creator Monetization & Double-Entry Ledger"]
    end

    L0 --> M_ID
    M_ID --> M_RBAC
    M_RBAC --> M_PROF
    M_PROF --> M_GRAPH
    M_GRAPH --> M_REBAC
    M_REBAC --> M_MEDIA
    M_REBAC --> M_POST
    M_MEDIA --> M_POST
    M_POST --> M_FEED
    M_REBAC --> M_GRP
    M_REBAC --> M_PAG
    M_GRP --> M_POST
    M_PAG --> M_POST
    M_POST --> M_SRCH
    M_GRP --> M_SRCH
    M_PAG --> M_SRCH
    M_GRAPH --> M_NOTIF
    M_POST --> M_NOTIF
    M_MOD --> M_NOTIF
    M_POST --> M_MOD
    M_GRP --> M_MOD
    M_PAG --> M_MOD
    M_REBAC --> M_MSG
    M_REBAC --> M_STR
    M_MEDIA --> M_STR
    M_POST --> M_ANL
    M_PAG --> M_ANL
    M_PAG --> M_ADS
    M_ANL --> M_ADS
    M_MOD --> M_ADS
    M_ADS --> M_MON
    M_ANL --> M_MON
```

---

## 3. التفصيل المعماري للأنظمة الـ 16

### 3.1 البنية التنظيمية للمستودع (Monorepo Layout)
```text
yamna/
├── apps/
│   ├── api/                 # الخلفية البرمجية (Modular Monolith — TypeScript / Node.js / REST + WS)
│   ├── web/                 # موقع المستخدمين + لوحة الإدارة (Next.js / React / TypeScript — RTL/LTR)
│   └── mobile/              # تطبيق Android (Flutter / Dart — يُربط بنفس عقد OpenAPI)
├── packages/
│   └── shared/              # أنواع البيانات المشتركة، قواعد التحقق، رموز الأخطاء، قاموس الترجمة AR/EN
├── docs/                    # مخططات OpenAPI وتقارير الأداء
├── SYSTEM_ARCHITECTURE.md
├── DATABASE_DESIGN.md
├── API_DOCUMENTATION.md
├── BUSINESS_RULES.md
├── SECURITY_DESIGN.md
├── IMPLEMENTATION_STATUS.md
├── TESTING_REPORT.md
└── TECHNICAL_DECISIONS.md
```

### 3.2 معمارية قاعدة البيانات (Database Architecture)
- **المحرك المعتمد:** **PostgreSQL** بوصفه قاعدة البيانات العلائقية المرجعية الوحيدة للمعاملات (OLTP)، مع دعم كامل لـ:
  - المفاتيح الأساسية `BIGINT GENERATED ALWAYS AS IDENTITY` والمفاتيح الأجنبية مع سياسات `ON DELETE` محددة بدقة.
  - قيود `CHECK` والفهارس الفريدة الجزئية (Partial Unique Indexes) لضمان سلامة القواعد في مستوى البيانات لا التطبيق فقط.
  - `TIMESTAMPTZ` لجميع الطوابع الزمنية بتوقيت UTC.
  - `JSONB` للبيانات الهيكلية المرنة (`audit_logs.before_data/after_data`، `notifications.payload_json`).
  - تطبيع النص العربي وفهارس `GIN` / `pg_trgm` للبحث.
  - جدول تدقيق `audit_logs` محمي بـ Trigger يمنع `UPDATE` و`DELETE` في مستوى قاعدة البيانات نفسها.
  - استقلالية طبقة الوصول عبر محرك SQL/Migration صريح (مع قابلية تشغيل PostgreSQL محليًا عبر **PGlite** المدمج — وهو محرك PostgreSQL حقيقي 100% يعمل بـ WASM دون الحاجة لتثبيت خادم خارجي أثناء التطوير والاختبارات الآلية — وربطه بخادم PostgreSQL إنتاجي عبر `DATABASE_URL` عند النشر!). *(انظر `TECHNICAL_DECISIONS.md` — القرار ADR-002)*.

### 3.3 معمارية واجهات البرمجة (API Architecture)
- **النمط:** `RESTful HTTP/JSON` بإصدار صريح `/api/v1/...` موثّق بمواصفة OpenAPI 3.1.
- **غلاف الاستجابة الموحد:**
  - نجاح: `{ "ok": true, "data": ..., "meta": { "requestId", "cursor"?, "hasMore"? } }`
  - خطأ (وفق RFC 7807 المبسط): `{ "ok": false, "error": { "code": "AUTH_INVALID_CREDENTIALS", "message": "...", "messageAr": "...", "details"?: [...] }, "meta": { "requestId" } }`
- **الترقيم:** Cursor-based Pagination (`cursor`, `limit`, default `20`, max `50`) للموجز والتعليقات والرسائل والإشعارات لضمان ثبات الصفحات وسرعتها على ملايين السجلات.
- **عدم التكرار (Idempotency):** ترويسة `Idempotency-Key` إلزامية للعمليات الحساسة (إنشاء منشور، إرسال رسالة، العمليات المالية والإعلانية).

### 3.4 معمارية المصادقة (Authentication Architecture)
- تجزئة كلمات المرور بـ **Argon2id** (ذاكرة ≥ 19 MiB، تكرار ≥ 2، مسار ≥ 1، Salt فريد).
- **Access Token (JWT HS256/EdDSA):** عمره 15 دقيقة، يحمل `sub` (معرّف المستخدم)، `sid` (معرّف الجلسة)، `ver` (إصدار الأمان لإبطال الجلسات عند تغيير كلمة المرور أو الإيقاف).
- **Refresh Token (Opaque 256-bit random):** يُخزن مجزّأً بـ `HMAC-SHA256` في جدول `user_sessions` مع `token_family_id`؛ يدعم التدوير الإلزامي وكشف إعادة الاستخدام (Reuse Detection) لإبطال العائلة فورًا عند الاشتباه بسرقة الرمز.
- **توثيق الهاتف والبريد:** رموز OTP من 6 أرقام مجزّأة بـ `HMAC-SHA256` (5 دقائق، استخدام مرة واحدة، حد 3/ساعة)، وروابط تفعيل بريد واستعادة كلمة مرور مجزّأة (30 دقيقة).
- **المصادقة الثنائية الاختيارية (2FA):** TOTP مشفّر السر بـ `AES-256-GCM` مع 8 رموز استرداد مجزّأة.

### 3.5 معمارية الصلاحيات المركزية (Central Authorization Architecture)
يمر كل طلب عبر محرك واحد `AuthorizationService.authorize(actor, action, resource)` يقيّم **5 بوابات متسلسلة**:
1. **بوابة حالة الحساب (Account State Gate):** هل حساب الفاعل `active`؟ (أم `pending_verification` / `restricted` / `suspended` / `deleted_anonymized`؟).
2. **بوابة الحظر الثنائي (Bilateral Block Gate):** هل يوجد حظر في أي اتجاه بين الفاعل وصاحب المورد؟ (يُستثنى فقط دور المشرف/المدير داخل نطاق لوحة الإشراف الرسمية).
3. **بوابة أدوار المنصة (Platform RBAC Gate):** فحص `roles` و`permissions` (`SUPER_ADMIN`, `ADMIN`, `MODERATOR`).
4. **بوابة أدوار الموارد (Resource Roles Gate):** فحص دور الفاعل داخل المجموعة (`admin`, `moderator`, `member`) أو الصفحة (`owner`, `editor`, `moderator`) — محصور بالمورد ذاته فقط.
5. **بوابة العلاقات والجمهور (ReBAC & Content Status Gate):** فحص `account_visibility`، و`posts.audience`، و`posts.status`، وعضوية المجموعة الخاصة، والصداقة والمتابعة النشطة.

### 3.6 معمارية معالجة الوسائط (Media Processing Architecture)
- واجهة تخزين مجردة `StorageAdapter` تدعم `S3/MinIO/R2` في الإنتاج و`LocalDiskStorageAdapter` في التطوير.
- التحقق الصارم من `Magic Bytes` (لا الامتداد فقط)، وتحديد الحجم (10 MB للصور، 50 MB و180 ثانية للفيديو).
- خط معالجة غير متزامن للصور: ضغط وتوليد أحجام (`thumb`, `medium`, `full`) بصيغة WebP + **تجريد كامل لبيانات EXIF** لمنع تسريب المواقع الجغرافية.

### 3.7 معمارية الإشعارات (Notification Architecture)
- إنشاء فوري للسجل في `notifications` (`channel = 'in_app'`) بوصفه المصدر المرجعي.
- دفع مهام التسليم الخارجية إلى طابور الخلفية لإرسالها عبر `PushAdapter (FCM)` و`EmailAdapter` بعد التحقق من `notification_preferences` (مع استثناء إشعارات الأمان والقرارات الإشرافية الإلزامية).

### 3.8 معمارية الاتصال الفوري (Real-Time Architecture — R6)
- بوابة WebSocket (`Socket.IO` أو `ws`) مصادَق عليها بـ JWT عند المصافحة.
- توزيع الأحداث أفقيًا عبر `Redis Pub/Sub` لضمان عمل عدة نسخ من الخادم.
- تغطي: إرسال واستقبال الرسائل الفورية، إيصالات التسليم والقراءة، مؤشر الكتابة، بث الإشعارات الحية، وحالة الاتصال (Presence اختيارية محكومة بالخصوصية).

### 3.9 معمارية المهام الخلفية والتخزين المؤقت (Background Jobs & Caching)
- **المهام الخلفية:** واجهة `JobQueueAdapter` تعمل على **BullMQ + Redis** في الإنتاج (مع إعادة المحاولة الأُسّية + Dead Letter Queue)، ومحرك `InProcessQueueAdapter` للاختبارات والتطوير المحلي دون تبعيات خارجية.
- **التخزين المؤقت:** واجهة `CacheAdapter` (Redis في الإنتاج / InMemory LRU في الاختبارات) لتخزين: عدادات Rate Limiting، وقائمة حظر الجلسات المُبطَلة، ونتائج الرواج الدورية، وذاكرة مؤقتة لصلاحيات الدور (TTL قصير + إبطال فوري عند التعديل).

### 3.10 معمارية البحث والمحتوى الرائج (Search & Trending Architecture)
- **البحث:** دالة تطبيع عربية حتمية `normalize_arabic(text)` داخل التطبيق وقاعدة البيانات + فهارس `GIN` على `tsvector` و`pg_trgm` للحسابات والمجموعات والصفحات والمنشورات، مع تمرير كل نتيجة عبر `AuthorizationService` لمنع تسريب محتوى خاص أو محظور.
- **المحتوى الرائج:** مهمة خلفية دورية (كل 15 دقيقة) تحسب درجة الرواج وفق عدد **الحسابات الفريدة النشطة الموثّقة** مع معامل اضمحلال زمني، وتستبعد تلقائيًا المنشورات المحذوفة أو المخفية أو قيد المراجعة.

### 3.11 معمارية ترتيب الموجز (Feed Ranking Architecture)
- واجهة موحدة `FeedRankingStrategy`:
  - **R3:** `ChronologicalFeedStrategy` (ترتيب زمني عكسي شفاف مع تصفية ReBAC وترقيم Cursor).
  - **R6:** `HybridRankedFeedStrategy` (إشارة الحداثة + قوة العلاقة + معدل التفاعل الموزون + تنويع المصادر + خفض وزن المحتوى المُبلَّغ عنه) مع إتاحة التبديل للمستخدم بين «الأحدث» و«المقترح».

### 3.12 معمارية الإشراف والحوكمة (Moderation Architecture)
- خط عمل ثلاثي المراحل:
  1. **فرز وقائي آلي:** فحص النص المُطبَّع عربيًا ضد جدول `banned_words` + حدود معدل النشر → تحويل الحالة إلى `pending_moderation` وإنشاء سجل في `reports` بمصدر `system` (لا حذف آلي أبدًا).
  2. **طابور المراجعة البشرية:** مرتَّب حسب الخطورة وعدد البلاغات الفريدة، مع سياق كامل للمراجع اليمني.
  3. **الاعتراض والتدقيق:** إشعار فوري بالقرار و`rule_code` و`reason` + مهلة اعتراض 14 يومًا + فرض مراجع مختلف برمجيًا + تعليق التقييد المؤقت خلال المراجعة + تسجيل غير قابل للتعديل في `audit_logs`.

### 3.13 معمارية الإحصائيات والإعلانات وتحقيق الأرباح (Analytics, Ads & Monetization — R6)
- **الإحصائيات:** مسار تسجيل أحداث خفيف (`analytics_events`) تُجمّعه مهمة ليلية/ساعية في جداول `daily_*_metrics` مجمّعة تحفظ خصوصية الأفراد.
- **الإعلانات:** حسابات إعلانية (`ad_accounts`) ← حملات (`ad_campaigns`) ← إعلانات (`ads`) تخضع لمراجعة بشرية (`pending_review → approved`)، تُحقَن في الموجز بسقف تكرار يومي واستهداف سياقي خالٍ من تتبع الموقع الجغرافي.
- **النظام المالي:** دفتر قيد مزدوج (`ledger_accounts`, `ledger_transactions`, `ledger_entries`) يضمن توازن المدين والدائن لكل حركة مالية، مع حماية ضد الإنفاق المزدوج (`Idempotency-Key` + `SELECT ... FOR UPDATE`).

---

## 4. خارطة الإصدارات وخطة التنفيذ (Phased Release Plan)

| الإصدار | الأنظمة المشمولة | يعتمد على | المكونات المشتركة | قاعدة البيانات | واجهات API الرئيسة | معايير القبول والاختبار |
|---|---|---|---|---|---|---|
| **R1 (الأساس الأمني)** | النواة المشتركة + الهوية والمصادقة + التحقق (OTP/Email) + الجلسات وتدوير الرموز + 2FA + دورة حياة الحساب + RBAC + سجل التدقيق | لا يوجد | Crypto, RateLimiter, i18n, AuditKernel, ErrorHandler | جداول R1 (10 جداول + Triggers التدقيق) | `/auth/*`, `/users/me/lifecycle`, `/admin/roles/*`, `/admin/audit-logs` | نجاح 100% لاختبارات الوحدة والتكامل والأمان (Argon2id، عمر <18، OTP HMAC، Reuse Detection، منع تعديل Audit، اختبارات سلبية للصلاحيات) + واجهة ويب مربوطة فعليًا. |
| **R2 (الرسم الاجتماعي)** | الملفات الشخصية + إعدادات الخصوصية + الصداقة + المتابعة + الحظر الثنائي + محرك ReBAC المركزي | R1 | Central Policy Engine (`ReBAC`) | جداول R2 (5 جداول + قيود المنع والترتيب) | `/profiles/*`, `/friends/*`, `/follows/*`, `/blocks/*`, `/privacy` | قبول الصداقة ينشئ متابعة `friendship`؛ إنهاؤها يحذفها ويُبقي `manual`؛ الحظر يمسح كل الروابط ويُرجع `404` للطرفين؛ اجتياز مصفوفة اختبارات خصوصية سلبية كاملة. |
| **R3 (المحتوى والموجز)** | خط الوسائط + المنشورات + التعليقات المتداخلة + التفاعلات + المشاركة + الموجز الزمني | R1, R2 | Media Storage Adapter, Feed Strategy, Cursor Pagination | جداول R3 (6 جداول + قيد حصرية السياق) | `/media/*`, `/posts/*`, `/comments/*`, `/reactions`, `/feed` | تطبيق جمهور المنشور والحظر في الموجز والمشاركة؛ التحقق من حجم/نوع الوسائط وتجريد EXIF؛ اختبار تسريب المحتوى الخاص. |
| **R4 (المجتمعات والبحث والإشعارات)** | المجموعات + الصفحات + البحث العربي المُطبَّع + المحتوى الرائج + الإشعارات وتفضيلاتها | R1, R2, R3 | Arabic Normalizer, Job Queue, FCM/Email Adapters | جداول R4 (8 جداول + فهارس GIN/pg_trgm) | `/groups/*`, `/pages/*`, `/search`, `/trending`, `/notifications/*` | عزل أدوار المجموعات والصفحات عن أدوار المنصة؛ البحث لا يُسرب محتوى خاصًا أو محظورًا؛ الرائج يستبعد المحذوف والمُقيد. |
| **R5 (الإشراف والحوكمة)** | قواعد المجتمع المؤرخة + الكلمات المحظورة + الفرز الآلي + البلاغات + العقوبات المتدرجة + الاعتراض المستقل + لوحة الإدارة | R1–R4 | Moderation Pipeline, Immutable Audit | جداول R5 (5 جداول + قيد استقلالية المراجع) | `/community-rules`, `/reports`, `/moderation/*`, `/appeals/*`, `/admin/*` | لا حذف آلي أبدًا؛ منع مراجعة المشرف لاعتراض على قراره؛ تعليق التقييد المؤقت خلال الاعتراض؛ توثيق 100% من القرارات في Audit Log. |
| **R6 (توسّع Facebook-Parity)** | المراسلات الفورية (WebSocket) + القصص (24h) + الترتيب الهجين للموجز + الإحصائيات + الإعلانات السياقية + تحقيق الأرباح والدفتر المالي | R1–R5 | WebSocket Gateway, Double-Entry Ledger, Analytics Rollup | جداول R6 (13 جدولًا) | `/conversations/*`, `/stories/*`, `/insights/*`, `/ads/*`, `/monetization/*` | توازن دفتر القيد المزدوج دائمًا؛ منع الإنفاق المزدوج؛ انتهاء القصص خلال 24 ساعة؛ حظر المراسلات للمحظورين؛ مراجعة الإعلانات قبل النشر. |
