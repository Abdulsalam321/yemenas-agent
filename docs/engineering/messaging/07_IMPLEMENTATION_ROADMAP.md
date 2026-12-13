# خارطة طريق التنفيذ وبوابات القبول والقرار الختامي — وحدة المراسلات (YAMNA)

**الوثيقة:** `docs/engineering/messaging/07_IMPLEMENTATION_ROADMAP.md`  
**المرحلة:** `COMMAND 01 — YAMNA MESSAGING ARCHITECTURE & PRODUCT DESIGN`  
**المرجع الإلزامي:** الوثائق [`01`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md)–[`06`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md)  
**الوضع:** خارطة طريق وتخطيط فقط — **لم يبدأ التنفيذ ولم يُشغَّل أي أمر Git أو تعديل برمجي**.

---

## 1. بوابات ما قبل التنفيذ الإلزامية (Phase 0 — Pre-Coding Gates)

**يُمنع منعًا باتًا البدء بتعديل أي ملف تطبيقي في المرحلة 02 قبل استيفاء البوابات الثلاث التالية:**

### البوابة 0A — تهيئة Git والنسخة الاحتياطية المتسقة خارج `htdocs` (مكتملة ومُعاد التحقق منها ✓ — راجع [`PHASE_0A_GIT_AND_BACKUP_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_0A_GIT_AND_BACKUP_REPORT.md))
تم تنفيذ البوابة 0A واسترداد خط الأساس القابل للبناء والتحقق منه بالكامل:
1. تحديث [`.gitignore`](file:///c:/xampp/htdocs/the%20end/.gitignore) بإضافة `.data/` لضمان استبعاد `.env` و`.data/` و`apps/api/.data/` و`node_modules/` و`dist/` و`.next/` و`*.log` (`0` ملفات حساسة مضافة).
2. نقل النسخة الاحتياطية المتسقة لقاعدة البيانات خارج نطاق خادم Apache (`C:\xampp\htdocs`) إلى مسار آمن معزول في `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` (`1,211` ملفًا، `30,971,305` بايت، `0` فروقات SHA-256 ضد الأصل وضد القاعدة الحية، والتحقق المنطقي بفتح نسخة مؤقتة معزولة في PGlite / PostgreSQL 16.4)، وإزالة النسخة المكشوفة سابقًا تحت `C:\xampp\htdocs\yamna-backups` بعد موافقة صريحة.
3. تهيئة Git بفرع `main` (`117f17b`)، ثم استعادة الملف الأصلي الموثَّق تشفيريًا `apps/api/src/kernel/rate-limit.service.ts` (192 سطرًا بتطابق SHA-256 كامل ضد `dist/kernel/rate-limit.service.js` و`.js.map`) عبر `git worktree` في التزام أمامي غير هدّام على `main`: **`49deb6d91e0156f9fae997b33f6f622d38fd6fb2`** (`49deb6d`)، وتقديم فرع العمل `feat/messaging-p0-foundation` بـ `git merge --ff-only main` مع الحفاظ على جميع ملفات Phase 2A الـ 11 غير الملتزَمة (`0` فروقات SHA-256، وبلا إنشاء أي Commit للتنفيذ قبل المراجعة المستقلة).

### البوابة 0B — قرارات مالك المنتج (`PD-01` إلى `PD-05` — معتمدة ✓)
تم اعتماد جميع قرارات مالك المنتج الخمسة (`PD-01`–`PD-05`) رسميًا بالخيارات الهندسية الموصى بها (انظر [`06_ARCHITECTURE_DECISIONS.md` (القسم 3)](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md)): `PD-01` (الخيار أ، مع استبعاد ج قياسيًا)، `PD-02` (`3` رسائل + `10` طلبات/يوم)، `PD-03` (إخفاء مقتطف النص افتراضيًا)، `PD-04` (الخيار أ: قراءة فقط + إتاحة `POST /read`)، `PD-05` (اعتماد تحديث اختبارات `r4b`/`p2`/`p4` في `Phase 2B`).

### البوابة 0C — فحص خط الأساس البصري للواجهة الحالية (Pre-2D Baseline Browser QA)
استعادة اتصال `chrome_devtools` MCP وتشغيل فحص قياس بصري حي على `MessagesPanel` **الحالية** عبر المقاسات (`320px/375px/768px/1024px/1440px` × `AR/EN`) لإغلاق الملاحظات غير المؤكدة في `01_BASELINE_AUDIT.md` **قبل بدء كتابة واجهة `Phase 2D`**. *(أما مصفوفة التحقق الـ 10 للواجهة الجديدة فتُشغَّل في بوابة القبول `Gate 2D-Exit` بعد إتمام `Phase 2D` وقبل الدمج — انظر [`05_UI_UX_SPECIFICATION.md` القسم 6](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/05_UI_UX_SPECIFICATION.md)).*

---

## 2. مخطط اعتماديات مراحل التنفيذ (Implementation Dependency Graph)

```mermaid
flowchart LR
    G0["Phase 0: بوابات الإطلاق<br/>(0A Git Baseline ✓ + 0B PD-01..05 ✓)"]
    P2A["Phase 2A (P0)<br/>ترحيل 008 + messaging_rate_limits<br/>+ 7 فهارس (2 تفرد + 5 خطط EXPLAIN)<br/>+ legacy_read_at + 10 Checksums + Quarantine"]
    P2B["Phase 2B (P0)<br/>MessagingModule Backend<br/>+ Pagination + Incoming-Only Read<br/>+ Explicit Accept Only (409) + 1 Notif<br/>+ Race-Free Idempotency + Isolated RateLimit"]
    P2C["Phase 2C (P0)<br/>Shared (8 Events) + RealtimeGateway<br/>+ Block Cache Purge<br/>+ Active-Only Recovery"]
    G0C["Gate 0C<br/>فحص خط الأساس البصري<br/>للواجهة الحالية (Chrome MCP)"]
    P2D["Phase 2D (P1)<br/>features/messaging/ UI<br/>+ Master-Detail + 12 States<br/>+ Search + Read Ticks + i18n<br/>+ /messages Routes"]
    G2D["Gate 2D-Exit (قبل الدمج)<br/>مصفوفة Browser QA الـ 10<br/>على الواجهة الجديدة"]
    P2E["Phase 2E (P2 - مستقل)<br/>مرفقات + ردود + حذف 15د<br/>+ تعديل + كتم/أرشفة + مجموعات"]

    G0 --> P2A
    P2A --> P2B
    P2B --> P2C
    P2C --> P2D
    G0C --> P2D
    P2D --> G2D
    G2D -. اعتماد منفصل .-> P2E
```

---

## 3. تفصيل المراحل، الاعتماديات، بوابات القبول، والاختبارات المطلوبة

### المرحلة `2A` (P0 — قاعدة البيانات والترحيل الآمن)
- **النطاق:**
  - إنشاء الترحيل `apps/api/src/db/migrations/008_messaging_normalized_schema.sql` (`conversations`, `conversation_participants`, `messages` شاملةً `legacy_read_at`, `message_deletions`, جدول حدود المعدل المخصّص المعزول `messaging_rate_limits`، الفهارس السبعة في الوثيقة 03 §4 — 2 تفرد جزئي + 4 أداء خطط استعلام + 1 تنظيف TTL — وعمود `notification_preferences.messages_push` دون أي تعديل على `auth_rate_limits`).
  - ترحيل ذري كامل وغير هدّام لبيانات `direct_messages` مع إبقاء `direct_messages` كمرجع احتياطي وإعداد سكربت التراجع الحاجز للطلبات (`messaging_rollback_quarantine_messages`) وحذف `messaging_rate_limits` النظيف عند التراجع.
- **الاعتماديات:** اكتمال البوابة `0A` و`0B`.
- **الاختبارات المطلوبة:**
  1. `messaging.migration.spec.ts`: زرع بيانات مسبقة في `direct_messages` (برسائل مقروءة بتواريخ مختلفة وغير مقروءة وعدة أزواج)، تشغيل الترحيل، التحقق من **الـ 10 Checksums الكاملة** (بما فيها بصمة الصف الكامل وفروقات غير المقروء لكل زوج و`legacy_read_at` واستمرارية `setval`).
  2. اختبار **التراجع الحامي للخصوصية**: إنشاء رسائل جديدة بعد `008` في محادثة مقبولة وأخرى في `pending_request` وثالثة في `declined`، تشغيل سكربت التراجع، وإثبات نسخ المقبولة فقط إلى `direct_messages` وبقاء **0 رسائل معلّقة و0 مرفوضة** داخل `direct_messages` (مع حفظها في `messaging_rollback_quarantine_messages`) وحذف `messaging_rate_limits` بلا مساس بـ `auth_rate_limits`.
  3. **اختبارات صحة وتزامن قيود التفرد لـ 2 فهرس جزئي وهدف التعارض في PostgreSQL 16 (`R-14`, `R-16`):** اختبار متزامن على `uq_conversations_direct_pair` و`uq_messages_idempotency` لإثبات منع ازدواجية الأزواج ومنع ازدواجية `client_message_id` (`SQLSTATE 23505`)، مع إثبات أن هدف التعارض الجزئي المصحّح `ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` يعمل بنجاح في PostgreSQL 16 وPGlite (بينما يُرفض الشكل غير المصحّح بدون `WHERE` بـ `SQLSTATE 42P10`)، والتحقق من مطابقة تعريفات الفهارس السبعة في `pg_indexes` ومن عدم تأثر `auth_rate_limits`.
  4. **اختبارات خطط الاستعلام والأداء عبر `EXPLAIN (ANALYZE, BUFFERS)` لـ 4 فهارس مراسلات + 1 فهرس تنظيف TTL وتوافق PGlite المستقل (`R-14`):** بعد `ANALYZE` على عيّنة **50,000 رسالة / 200+ محادثة / 50+ مستخدمًا / 5,000 صف منتهي في `messaging_rate_limits`** على قواعد بيانات اختبارية معزولة (PGlite بالذاكرة وعلى القرص المؤقت، مع دعم اختياري لـ `TEST_POSTGRES_URL` على خادم PostgreSQL 16 خارجي)، التحقق من المعايير المخصّصة لكل استعلام في [`03_DATABASE_AND_MIGRATION_DESIGN.md` (§4.1)](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md) (استخدام `idx_conv_part_inbox_order`، `idx_messages_conv_id_desc`، `idx_conv_part_user_unread`، `idx_conv_part_user_peer`، `idx_messaging_rate_limits_expires`؛ صفر `Seq Scan` على `messages` و`messaging_rate_limits`؛ وسقوف زمن `p95` وصفحات `shared hit + read` — **دون حظر أعمى على `Seq Scan` في الجداول الصغيرة المرافقة مثل `users`/`blocks`**).
- **بوابة القبول:** 100% تطابق للـ 10 Checksums على PGlite وPostgreSQL + نجاح اختبار التراجع الحامي للخصوصية + نجاح اختبارات التفرد و`EXPLAIN (ANALYZE, BUFFERS)` + نجاح جميع الاختبارات الـ 134 الحالية بلا تراجع.

### المرحلة `2B` (P0 — بناء `MessagingModule` وفك الاقتران عن `SocialHub`)
- **النطاق:**
  - إنشاء `apps/api/src/modules/messaging/` (`MessagingModule`, `MessagingController`, `MessagingRepository`, `MessagingPolicyService`, `ConversationsService`, `MessagesService`, `MessageRequestsService`, `MessagingEventsService`, `messaging.schemas.ts`).
  - نقل منطق ومسارات المراسلة من `SocialHubController` و`SocialHubService` مع إزالة اعتمادية `ContentService` من المراسلات والإبقاء الكامل على `stories` و`saved_posts` و`events` في `SocialHub`.
  - توسيع `RateLimitService` بدالتين معزولتين فقط (`assertAndConsumeMessagingQuota` و`purgeExpiredMessagingBuckets`) على الجدول المخصّص `messaging_rate_limits` (`msg:burst:{userId}`, `msg:hourly:{userId}`, `msg:req_daily:{userId}`) مع الإبقاء التام على `auth_rate_limits` ودوالها الحالية دون أي تعديل (`R-15`).
  - تطبيق: Pagination ثنائي الاتجاه (`beforeId` / `sinceId` / Latest-First)، Cursor لصندوق الوارد وعدّاد `totalUnread` الشامل، فصل `GET` عن `POST .../read` للرسائل الواردة فقط (`sender_user_id <> reader` + `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`)، سياسة `message_requests` الكاملة بقاعدة **القبول الصريح فقط (`R-12` — رفض `POST /messages` من المستلم قبل القبول بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` وصفر قبول تلقائي بالرد)** مع `viewerRequestStatus` + `peerRequestState` بإخفاء `declined` سلبًا + `canSend`/`sendBlockedReason` + إشعار واحد فقط للطلب + `accept(markAsRead)` / `reject` + ترقية تلقائية عند الصداقة، سلوك المحادثات التاريخية مع `friends_only`، معاملات ACID + **التسلسل السداسي المقاوم لسباق أول رسالة (`R-13` — فحص مبدئي ← قفل `FOR UPDATE` ← فحص ثانٍ تحت القفل ← `SAVEPOINT sp_msg_quota_insert` + حصة ذرية + `INSERT` ← سقوط آمن `23505`)**، وفئة الإشعارات المستقلة `'messages'` دون مقتطف نص.
- **الاعتماديات:** اكتمال المرحلة `2A`.
- **الاختبارات المطلوبة:**
  1. `messaging.pagination-unread.spec.ts`: >100 رسالة (فتح أولي + `beforeId` + `sinceId` + منع الدمج) و>30 محادثة (`totalUnread` دقيق) وحفظ `legacy_read_at` للرسائل المرحّلة.
  2. `messaging.read-semantics.spec.ts`: إثبات أن `GET` لا يغيّر `readAt`، ورفض معرّف رسالة أرسلها القارئ نفسه بـ `400 INVALID_READ_WATERMARK`، ورفض القراءة على `pending_request` بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`، وإتاحة `POST /read` في محادثة تاريخية تحولت إلى `friends_only`.
  3. `messaging.requests-policy.spec.ts`: اختبار `everyone` و`friends_only` (الجديدة والتاريخية غير المتماثلة + `canSend: false`) و`message_requests` (`viewerRequestStatus` مقابل `peerRequestState`، إخفاء `declined` في `GET`، **إثبات رفض `POST /messages` المباشر من المستلم على طلب معلّق بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` بصفر رسائل مدرجة وصفر انتقال للحالة — لا قبول تلقائي بالرد (`R-12`)**، إشعار واحد فقط للرسالة #1 وصفر للرسالتين #2–#3، سقف 3 رسائل، 10 طلبات يوميًا، `accept(markAsRead)`، `reject`، `block`، الترقية التلقائية عند الصداقة).
  4. `messaging.reliability-security.spec.ts`: ACID rollback، عزل فشل Push، **اختبار تكامل متزامن لأول رسالة مكررة (`R-13` — إطلاق طلبات متوازية `Promise.all` بنفس `Idempotency-Key`/`clientMessageId` قبل إنشاء المحادثة وإثبات: محادثة واحدة، رسالة واحدة بنفس `id` بحالات `201` + `200`، إشعار واحد، حدث فوري واحد، واستهلاك وحدة حصة Rate Limit واحدة فقط)**، إعادة محاولة بنفس `Idempotency-Key` عند الحد 20/20 تنجح بـ `200 OK` بلا استهلاك حصة، اختبار التزامن للنافذة الذرية (`429 MESSAGING_RATE_LIMITED` / `MESSAGING_HOURLY_LIMIT_EXCEEDED` / `MESSAGE_REQUEST_DAILY_LIMIT` مع `Retry-After`) + إعادة ضبط النافذة عند انتهاء `window_expires_at` + تنظيف `purgeExpiredMessagingBuckets` + **اختبار عزل وتوافق خلفي (`R-15`) يثبت أن استنفاد حصص `messaging_rate_limits` لا يؤثر مطلقًا على أقفال تسجيل الدخول/OTP في `auth_rate_limits`**، وحسابات `restricted`/`suspended`/`deleted_anonymized`.
  5. تحديث منضبط لـ `r4b.social-hub.spec.ts` و`p2.realtime-gateway.spec.ts` و`p4.recovery-scalability.spec.ts` + اختبار عدم تراجع كامل لوظائف `SocialHub` (`stories`, `saved_posts`, `events`) و`p0b.notifications-privacy.spec.ts` و`r1.integration.security.spec.ts`.
- **بوابة القبول:** `typecheck` 3/3 PASS + نجاح كامل حزم Jest (القديمة والجديدة) بنسبة 100%.

### المرحلة `2C` (P0 — البث الفوري، الحظر اللحظي، والاسترداد الآمن)
- **النطاق:**
  - تحديث [`packages/shared/src/realtime.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/realtime.ts) و[`packages/shared/src/notifications.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/notifications.ts) بالأحداث الثمانية (بما فيها فصل `message_request.created` عن `message_request.updated` و`messaging.cache_purge`) وفئة `'messages'`.
  - تحديث `RealtimeGateway`: منع `restricted` والطلبات غير المقبولة والمحادثات المحظورة بـ `friends_only` في `handleDmTyping`، وبث `messaging.cache_purge` داخل `handleRoomEviction('bilateral_block')`.
  - تحديث `realtime-client.ts` و`RealtimeRecoveryCoordinator`: معالجة الأحداث الثمانية، التطهير الفوري عند الحظر، وقصر استرداد `?sinceId=` على المحادثة المفتوحة النشطة فقط (`activeThreadPeerId`) دون المساس بحالة القراءة.
- **الاعتماديات:** اكتمال المرحلة `2B`.
- **الاختبارات المطلوبة:**
  1. توسيع `p2.realtime-gateway.spec.ts` و`p4.recovery-scalability.spec.ts` لتغطية `message_request.created` (الرسالة #1 فقط)، `message_request.updated` (الرسائل اللاحقة بلا إشعار)، `message_request.accepted`/`rejected`، `messaging.cache_purge` عند الحظر، ومنع `dm:typing` في `pending_request` و`friends_only` وللحساب `restricted`.
  2. توسيع `apps/web/tests/realtime-client.test.ts` و`p4-recovery.test.ts` و`notifications.test.ts` لإثبات أن Recovery لا يقرأ محادثات خلفية وأن `dm.created` يطابق `clientMessageId` بلا تكرار.
- **بوابة القبول:** 100% نجاح اختبارات الخادم والواجهة + قياس زمن توصيل DM الفوري `p95 < 250ms` (خط الأساس المقاس `25.8–35.6ms`).

### المرحلة `2D` (P1 — تجربة الواجهة اليومية المتكاملة + بوابة القبول البصري `2D-Exit`)
- **النطاق:**
  - استخراج `apps/web/src/features/messaging/` وإبقاء غلاف رفيع في `SocialHubPanels.tsx`.
  - بناء Inbox بالبحث والفلاتر، `NewConversationModal` المستقل (وإزالة قائمة الـ 15 عضوًا الثابتة)، صندوق الطلبات المربوط بـ `viewerRequestStatus` و`peerRequestState`، `ConversationThread` بـ Smart Auto-Scroll وفواصل التاريخ وإيصالات القراءة (`✓`/`✓✓`) و`canSend`/`sendBlockedReason`، `MessageComposer` متعدد الأسطر بحد 2000 حرف، والتحديث التفاؤلي مع Retry.
  - تطبيق Mobile Master-Detail + زر الرجوع + إخفاء `mobile-bottom-nav` داخل الدردشة + دعم `visualViewport`، ومسارات `/messages` و`/messages/[peerId]`.
  - تطبيق كافة إصلاحات `C-10` و`C-12` (النقر على إشعار الرسالة، `avatarMediaId` من Profile، سقف `99+`/`9+`، قلب `SendIcon` في RTL، توحيد `i18n`، تفضيل `messagesPush`).
  - **حماية صارمة لهوية يمنا:** إبقاء زر الريلز بلونه الأحمر الافتراضي دون مساس.
- **الاعتماديات للبدء:** اكتمال `2C` + استيفاء **البوابة `0C`** (فحص خط الأساس البصري للواجهة الحالية عبر `chrome_devtools` MCP).
- **بوابة الدمج الإلزامية (`Gate 2D-Exit`):**
  1. نجاح 100% لاختبارات وحدة TanStack Query hooks (إرسال تفاؤلي + Rollback + Retry + إزالة التكرار + عدم كسر `query-layer.test.ts` المشترك مع Topbar + إرسال `POST /read` للرسائل الواردة فقط).
  2. تنفيذ وتوثيق **مصفوفة الفحص البصري الـ 10 بالكامل** على الواجهة الجديدة في المتصفح الحي (`320px/375px/768px/1024px/1440px` × `AR RTL` / `EN LTR` + لوحة المفاتيح + Scroll + رسائل طويلة + قائمة طويلة + انقطاع الاتصال) بنسبة 10/10 وصفر أخطاء Console/Network.

### المرحلة `2E` (P2 — ميزات التوسع المتقدم — خارج نطاق الإطلاق الأول)
- **تتطلب اعتمادًا مستقلًا بعد استقرار P0 وP1:**
  - المرفقات (`media_asset_id` عبر `MediaService`)، الرد على رسالة (`reply_to_message_id`)، حذف الرسالة لدي (`message_deletions`) أو للجميع خلال 15 دقيقة مع حفظ الأثر للبلاغات (`BR-MSG-03`)، تعديل الرسالة، التفاعلات، الأرشفة/الكتم/التثبيت، والمحادثات الجماعية حتى 100 عضو (`BR-MSG-01`).

---

## 4. ضمان الحفاظ الكامل على جميع وظائف `SocialHub` الحالية

1. **فصل نظيف بلا لمس لمنطق النطاقات الثلاثة الأخرى:** تبقى `createStory`, `listActiveStories`, `markStoryViewed`, `deleteStory`, `savePost`, `unsavePost`, `listSavedPosts`, `createEvent`, `listEvents`, `rsvpEvent` في `SocialHubController` و`SocialHubService` و`EventsPanel` و`SavedPostsPanel` دون تغيير أي مسار أو DTO أو جدول (`stories`, `story_views`, `saved_posts`, `events`, `event_rsvps`).
2. **عدم كسر الاستيرادات في الواجهة:** يُبقي `SocialHubPanels.tsx` تصدير `EventsPanel` و`SavedPostsPanel` و`PeerMini` و`MessagesPanel` (كغلاف مؤقت) حتى انتقال `page.tsx` الكامل.
3. **حارس الانحدار الآلي:** يُشغَّل الاختبار [`r4b.social-hub.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts) (اختبارات 1 و2 و4 للقصص والمحفوظات والفعاليات وصور الملف الشخصي، والاختبار 3 بعد تحديثه للرسائل) و[`query-layer.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/query-layer.test.ts) بعد كل خطوة دمج.

---

## 5. التقرير الختامي وقرار البوابة (القسم 19 من COMMAND 01)

### القرار النهائي

## **`READY FOR IMPLEMENTATION DESIGN APPROVAL`**

**مسوّغات القرار:**
- جميع المشكلات الـ 13 المؤكدة (`C-01`–`C-13`) حُسمت تقنيًا بحلول متماسكة وموثّقة عبر المستندات الستة (`02`–`07`).
- اجتازت الوثائق **ثلاث جولات** من مراجعة Independent Architecture Reviewer (المحاور الـ 12 + جميع القضايا الـ 16 العابرة للوثائق `R-01`–`R-16`) دون بقاء أي تناقض تقني في العقود أو قاعدة البيانات أو التزامن أو الصلاحيات أو البث الفوري.
- لا توجد قرارات تقنية أو منتجية معلّقة؛ **اعتُمدت جميع قرارات مالك المنتج (`PD-01`–`PD-05` — Gate `0B ✓`) واكتملت البوابة `0A ✓`**، وتبقى فقط بوابات الفحص البصري `0C` (قبل `Phase 2D`) و`2D-Exit` (المصفوفة الـ 10 قبل دمج `Phase 2D`).

---

### الإجابات المباشرة على الأسئلة الخمسة الإلزامية (القسم 19)

1. **ما قرارات مالك المنتج (`PD-01`–`PD-05` — معتمدة بالكامل ✓)?**
   - **`PD-01` (`R-11` — معتمد ✓):** **الخيار أ** (إبقاء السجل مجهول الهوية «مستخدم محذوف» للقراءة فقط، مع بقاء الخيار ب كبديل مستقبلي، وتثبيت **الخيار ج — الحذف الكامل** كغير مدعوم صراحةً في المسار القياسي ومقتصر حصريًا على تجاوز امتثال قانوني استثنائي بشرط 0 بلاغات مفتوحة وتدقيق إلزامي).
   - **`PD-02` (معتمد ✓):** سقف `3` رسائل في طلب مراسلة قبل القبول + حد يومي `10` طلبات جديدة.
   - **`PD-03` (معتمد ✓):** إخفاء مقتطف نص الرسالة من `notifications.payload_json` وإشعارات Push افتراضيًا حمايةً للخصوصية.
   - **`PD-04` (معتمد ✓):** **الخيار أ** للمحادثة التاريخية عند التحوّل إلى `friends_only` أو إلغاء الصداقة (قراءة فقط مع `canSend: false` وإتاحة `POST /read` لتصفير العداد وحجب `dm:typing`).
   - **`PD-05` (معتمد ✓):** تحديث الاختبارات الثلاثة القديمة (`r4b`, `p2`, `p4`) في `Phase 2B` للانتقال من القراءة الضمنية على `GET` إلى `POST /read` وإنفاذ `message_requests`.

2. **ما التغييرات التي ستُنفَّذ في المرحلة 02؟**
   - تنفيذ نطاق **P0** بالكامل (`Phase 2A` ترحيل `008` غير الهدّام شاملةً `legacy_read_at` وجدول `messaging_rate_limits` المعزول والـ 7 فهارس مفصولة القبول و10 Checksums وحجر التراجع + `Phase 2B` بناء `MessagingModule` وفك الاقتران وإصلاح Pagination والقراءة للرسائل الواردة فقط و`message_requests` بقاعدة القبول الصريح فقط والتسلسل السداسي المقاوم لسباق `Idempotency` في أول رسالة وحدود المعدل المعزولة وفئة الإشعارات `messages` + `Phase 2C` تحديث عقود البث الفوري الثمانية والحظر اللحظي والاسترداد النشط فقط)، يليه نطاق **P1** (`Phase 2D` واجهة `features/messaging/`، Master-Detail للهاتف، البحث، إيصالات القراءة، الحالات الـ 12، المسارات، وتوحيد `i18n`). **تبقى ميزات P2 خارج المرحلة 02** حتى اعتماد مستقل.

3. **ما المخاطر التي تتطلب تجهيز Git قبل البرمجة؟**
   - غياب `.git` يعني غياب `git diff` والفروع المعزولة والتراجع الآلي الفوري عند أي خطأ في ترحيل `008` أو فصل `SocialHub` أو تعديل `RealtimeGateway`/`page.tsx`؛ ما يعرّض التعديلات المحلية المستقرة (المراحل P0–P4 بنجاح 134/134) لخطر الضياع أو صعوبة تتبع الانحدار. لذا تُعد تهيئة Git وأخذ Baseline Commit (مع استبعاد `.env` و`.data/`) بوابة غير قابلة للتجاوز قبل أول سطر كود.

4. **ما اختبارات المتصفح التي يجب إكمالها للواجهة الأمامية (تسلسل ذو مرحلتين)؟**
   - **قبل بدء `Phase 2D` (البوابة `0C` — فحص خط الأساس):** فور استعادة `chrome_devtools` MCP، تُقاس `MessagesPanel` الحالية عبر المقاسات (`320px/375px/768px/1024px/1440px` × `AR RTL / EN LTR`) لإغلاق الملاحظات غير المؤكدة في `01_BASELINE_AUDIT.md`.
   - **بعد بناء `Phase 2D` وقبل الدمج (البوابة `2D-Exit` — القبول الكامل):** تشغيل المصفوفة الـ 10 كاملةً على الواجهة الجديدة: Desktop/Mobile × Arabic RTL / English LTR عبر المقاسات الخمسة + لوحة المفاتيح الافتراضية دون تداخل + Scroll Behavior وتثبيت الموضع عند `beforeId` + رسائل طويلة (2000 حرف) + قائمة محادثات طويلة (50+) + انقطاع الشبكة وإعادة الاتصال دون تعليم محادثات خلفية كمقروءة.

5. **كيف سنحافظ على جميع وظائف `SocialHub` الحالية؟**
   - عبر استخراج المراسلات فقط إلى `MessagingModule` و`features/messaging/` مع إبقاء كامل متحكمات وخدمات وجداول ومكوّنات القصص (`stories`) والمحفوظات (`saved_posts`) والفعاليات (`events`) سليمة في `SocialHubController`/`SocialHubService`/`SocialHubPanels.tsx` دون تغيير مساراتها أو عقودها، وتوفير غلاف تصدير متوافق مؤقت لـ `MessagesPanel`، والتحقق الإلزامي بنجاح `r4b.social-hub.spec.ts` و`query-layer.test.ts` بعد كل خطوة.
