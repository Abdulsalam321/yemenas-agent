# سجل القرارات المعمارية (Decision Register & ADRs) والمراجعة المستقلة — وحدة المراسلات (YAMNA)

**الوثيقة:** `docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md`  
**المرحلة:** `COMMAND 01 — YAMNA MESSAGING ARCHITECTURE & PRODUCT DESIGN`  
**المرجع الإلزامي:** [`01_BASELINE_AUDIT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md)  
**الوضع:** تصميم وتوثيق فقط (Zero Code Changes).

---

## 1. سجل تحليل وحسم المشكلات المؤكدة (`C-01` إلى `C-13` — Decision Register)

> **حد فاصل صارم:** يغطي هذا السجل **المشكلات الـ 13 المؤكدة بالأدلة في [`01_BASELINE_AUDIT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md)** فقط، ولا يخلطها مع الملاحظات البصرية غير المختبرة حيًّا (التي خُصصت لها بوابة الفحص البصري ذات المرحلتين في [`05_UI_UX_SPECIFICATION.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/05_UI_UX_SPECIFICATION.md#L173-L190)).

---

### `C-01` — اقتطاع الرسائل الأحدث وغياب الترقيم الخلفي (`ORDER BY id ASC LIMIT 100`)
- **الأولوية:** `P0 — حرجة`
- **السبب الجذري:** استعلام `getThread()` في [`social-hub.service.ts:547-548`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L547-L548) يرتّب تصاعديًا مع `LIMIT 100` عند `sinceId IS NULL`؛ ما يُعيد أقدم 100 رسالة فقط ويسقط الرسالة #101 وما بعدها نهائيًا.
- **الطبقات والملفات المتأثرة:** قاعدة البيانات (`messages`), `MessagingRepository`, `MessagesService`, `MessagingController`, `features/messaging/messaging.queries.ts`, `ConversationThread.tsx`.
- **الحل المعماري المقترح:** ترقيم صفحات ثنائي الاتجاه بالمفتاح (`beforeId` للأقدم و`sinceId` للأحدث) مع جلب أحدث `40` رسالة افتراضيًا عبر `ORDER BY id DESC LIMIT limit+1` ثم عكس الترتيب للعرض التصاعدي، وتمرير المعرّفات كنصوص `BigInt`-آمنة.
- **البدائل المدروسة:** (1) `OFFSET/LIMIT` — رُفض لبطئه عند الصفحات العميقة واضطرابه عند وصول رسائل جديدة. (2) رفع `LIMIT` إلى 500 — رُفض لأنه يؤجل الخلل فقط ويضر الأداء.
- **آثار الحل على النظام:** إتاحة الرسائل الأحدث دائمًا مع تحميل تاريخي سلس بلا حد أقصى.
- **التوافق مع البيانات والواجهات الحالية:** الاستجابة تبقى مصفوفة مرتّبة تصاعديًا `[الأقدم ... الأحدث]` مع إضافة حقول `meta.hasMoreOlder` و`meta.beforeCursor` غير الكاسرة.
- **الاختبارات المثبِتة للنجاح:** زرع 150 رسالة في محادثة والتحقق من أن الفتح الأولي يعيد الرسائل #111..#150، وأن `?beforeId=111` يعيد #71..#110، وأن `?sinceId=150` يعيد ما بعد #150 فقط بدون تكرار.
- **المخاطر المتبقية:** قفز موضع التمرير في الواجهة عند إدراج رسائل أقدم — تُعالج بتثبيت `scrollHeight` delta في `ConversationThread`.

### `C-02` — عدم تنفيذ سياسة `who_can_message = 'message_requests'`
- **الأولوية:** `P0 — حرجة`
- **السبب الجذري:** [`social-hub.service.ts:381`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L381) و[`realtime.gateway.ts:1074`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L1074) يفحصان `=== 'friends_only'` فقط، مما يترك القيمة الافتراضية `'message_requests'` مكافئة لـ `'everyone'`.
- **الطبقات والملفات المتأثرة:** `conversation_participants.request_status`, `MessagingPolicyService`, `MessagesService`, `MessageRequestsService`, `RealtimeGateway`, `packages/shared/src/realtime.ts`, `MessageRequestBanner.tsx`.
- **الحل المعماري المقترح:** تنفيذ آلة حالات كاملة (`accepted` / `pending_request` / `declined`) في `conversation_participants` مع فصل دلالي واضح في API بين `viewerRequestStatus` (صف المشاهد) و`peerRequestState: 'accepted' | 'pending'` (صف الطرف المقابل مع إخفاء `'declined'` في `GET`/WS) و`canSend` / `sendBlockedReason`؛ عزل غير الأصدقاء في صندوق الطلبات؛ فرض **القبول الصريح فقط (`R-12` — `POST /accept` أو الترقية التلقائية عند تحقق الصداقة؛ لا يوجد قبول تلقائي بالرد)** مع إخفاء Composer وإرجاع `canSend: false, sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'` ورفض أي `POST /messages` أو `POST .../read` مباشر من المستلم قبل القبول بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`؛ حجب `read_at` و`dm.read` و`dm:typing` قبل القبول؛ **إصدار إشعار واحد + `message_request.created` للرسالة #1 فقط، و`message_request.updated` بصفر إشعارات للرسالتين #2–#3**؛ فرض سقف 3 رسائل معلّقة و10 طلبات/يوم؛ وتوفير إجراءات `accept` (مع `markAsRead` افتراضي `true`) / `reject` / `block` دون اقتران بـ `SocialGraphService`.
- **البدائل المدروسة:** (1) إنشاء جدول خامس منفصل `message_requests` — رُفض لتسببه بازدواجية مصدر الحقيقة مع `conversation_participants`. (2) تحويل `message_requests` إلى `friends_only` — رُفض لمخالفته `BR-MSG-02` وواجهة الإعدادات القائمة. (3) القبول التلقائي بالرد — رُفض لتناقضه مع إخفاء مربع الكتابة لدى المستلم وغياب مسار UI/API متكامل له.
- **آثار الحل على النظام:** تحقيق الخصوصية الافتراضية المصمّمة في يمنا ومنع إزعاج غير الأصدقاء والإشعارات المكررة والقبول العرضي غير المقصود.
- **التوافق مع البيانات والواجهات الحالية:** المحادثات المرحّلة من `direct_messages` تُوسَم كـ `'accepted'` حتى لا تختفي محادثات المستخدمين القائمة؛ وتُحدَّث تهيئة الاختبارات الثلاثة القديمة (`r4b`, `p2`, `p4`) بما يعكس السياسة الصحيحة.
- **الاختبارات المثبِتة للنجاح:** اختبارات تكامل لكل من `everyone` و`friends_only` (بما فيها المحادثات التاريخية) و`message_requests` (عزل الصندوق، `viewerRequestStatus` مقابل `peerRequestState`، إخفاء `declined` في `GET`، **رفض `POST /messages` و`POST .../read` من المستلم قبل القبول بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` دون تغيير الحالة**، صفر إشعارات مكررة في الرسالتين #2–#3 + `message_request.updated`، غياب `dm.read` و`dm:typing` قبل القبول، سقف 3 رسائل، قبول/رفض/حظر).
- **المخاطر المتبقية:** التباس المستخدمين في الاختبارات القديمة إذا لم تُحدَّث مع نفس المرحلة — معالج بخطة تحديث متزامنة في Phase 2B.

### `C-03` — الاسترداد اللحظي يغيّر حالة القراءة لمحادثات غير مفتوحة (`GET` له أثر جانبي)
- **الأولوية:** `P0 — حرجة`
- **السبب الجذري:** [`social-hub.service.ts:508-513`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L508-L513) ينفّذ `UPDATE read_at = NOW()` داخل `GET /messages/:peerUserId`، و[`realtime-recovery.ts:369-382`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-recovery.ts#L369-L382) يمر على كل خيط مخزّن في كاش TanStack Query (لمدة 5 دقائق) ويستدعي `GET ?sinceId=`.
- **الطبقات والملفات المتأثرة:** `MessagesService`, `ConversationsService`, `MessagingController`, `RealtimeRecoveryCoordinator`, `useActiveConversation.ts`.
- **الحل المعماري المقترح:** (1) جعل `GET /messages/:peerUserId` و`GET /conversations/:id/messages` قرائيَّين 100% دون أي تعديل على `read_at`. (2) إضافة نقطة نهاية صريحة `POST /api/v1/messages/:peerUserId/read` (و`/conversations/:id/read`) بـ `lastReadMessageId` يتحقق بصرامة من أن الرسالة **واردة من الطرف المقابل حصرًا (`sender_user_id <> $readerUserId`)** مع `FOR UPDATE` ورفض قطعي `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` للطلبات غير المقبولة، وإتاحة القراءة لتصفير العداد في المحادثات التاريخية التي تحولت إلى `friends_only`. (3) حصر استرداد `RealtimeRecoveryCoordinator` في المحادثة المفتوحة النشطة فقط (`activeThreadPeerId`).
- **البدائل المدروسة:** إضافة معامل `?markRead=false` على `GET` مع إبقاء الافتراضي `true` — رُفض لأنه يُبقي خرق مبدأ HTTP GET الآمن ويُعرّض أي مستهلك مستقبلي أو Prefetch لنفس الخلل.
- **آثار الحل على النظام:** القضاء التام على إيصالات القراءة الكاذبة، ومنع تزوير `lastReadMessageId` برسائل المرسل نفسه، وتقليص استعلامات الاسترداد.
- **التوافق مع البيانات والواجهات الحالية:** المسار `GET /messages/:peerUserId` يبقى بنفس البنية الشكلية، وتُحدَّث اختبارات `r4b`/`p2`/`p4` لاستدعاء `POST .../read` صراحةً.
- **الاختبارات المثبِتة للنجاح:** اختبار يثبت أن `GET` (الابتدائي ومع `sinceId`) يترك `unreadCount` و`readAt` دون تغيير، وأن تمرير معرّف رسالة أرسلها القارئ نفسه يُرفض بـ `400 INVALID_READ_WATERMARK`، وأن `POST .../read` على `pending_request` يُرفض بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`، وأن تبديل التبويب لا يعلّم محادثة خلفية كمقروءة.
- **المخاطر المتبقية:** نسيان استدعاء `POST /read` عند وصول رسالة والمحادثة مفتوحة — يُعالج بـ Hook مركزي `useActiveConversation` يراقب `visibilityState === 'visible'` والقرب من أسفل القائمة ولا يمرّر إلا أعلى `id` لرسالة واردة.

### `C-04` — ضعف استعلامات صندوق الوارد والفهارس وعدّاد غير المقروء المقيّد بـ 30 محادثة
- **الأولوية:** `P0 — عالية`
- **السبب الجذري:** عدم مطابقة فهرس التعبير `idx_dm_pair_created` لشروط `WHERE` في `direct_messages`، واستخدام `ROW_NUMBER()` + Subquery مترابطة + `LIMIT 30` مع جمع `totalUnread` للـ 30 محادثة فقط.
- **الطبقات والملفات المتأثرة:** مخطط قاعدة البيانات وفهارس الترحيل `008` السبعة (6 فهارس مراسلات أساسية: 2 تفرد جزئي + 4 خطط استعلام + 1 فهرس تنظيف TTL لـ `messaging_rate_limits`), `MessagingRepository`, `ConversationsService`.
- **الحل المعماري المقترح:** الانتقال إلى `conversation_participants` مع `last_activity_at` و`last_activity_msg_id` و`unread_count` ذري، وفصل التحقق بوضوح (`R-14`) بين فهرسَي التفرد الجزئيَّين (`uq_conversations_direct_pair`, `uq_messages_idempotency`) وفهارس الأداء الأربعة (`idx_conv_part_inbox_order`, `idx_conv_part_user_unread`, `idx_conv_part_user_peer`, `idx_messages_conv_id_desc`) وفهرس التنظيف (`idx_messaging_rate_limits_expires`) المتوافقة 100% مع PostgreSQL وPGlite، مع Cursor Pagination لصندوق الوارد وحساب `totalUnread` الشامل.
- **البدائل المدروسة:** إضافة فهرسَين على `direct_messages` فقط — رُفض لأنه يبقي `ROW_NUMBER()` والـ Subquery ويفشل عند دعم `message_requests` والمجموعات.
- **آثار الحل على النظام:** تحول تعقيد صندوق الوارد واستعلامات الرسائل إلى `Index Scan` بزمن $O(\log N)$ ودقة 100% للعداد.
- **التوافق مع البيانات والواجهات الحالية:** الحفاظ على `meta.unreadCount` في `GET /messages/conversations` بنفس الاسم والمكان لـ Topbar و`AppSidebar`.
- **الاختبارات المثبِتة للنجاح (`R-14`):** (1) اختبار 45 محادثة برسائل غير مقروءة في المحادثة #40 يتحقق من دقة `totalUnread`. (2) **اختبارات صحة وتزامن لـ 2 فهرس تفرد جزئي** (`uq_conversations_direct_pair`, `uq_messages_idempotency`). (3) **اختبارات `EXPLAIN (ANALYZE, BUFFERS)` مخصّصة لكل استعلام لـ 4 فهارس أداء + 1 فهرس تنظيف** بعد `ANALYZE` على 50,000 رسالة / 200+ محادثة / 5,000 صف منتهي بمعايير خطة وزمن `p95` وسقف صفحات محددة (`03` §4.1) **دون حظر أعمى على `Seq Scan` في الجداول الصغيرة المرافقة (`users`/`blocks`)**.
- **المخاطر المتبقية:** انحراف `unread_count` المجمّع في حال كتابة مباشرة غير منضبطة — يُمنع بإعادة الحساب الذري داخل `markRead` والتحديث المحصور في `MessagingRepository` فقط.

### `C-05` — غياب Rate Limiting الموزّع على إرسال الرسائل وعزل التخزين عن المصادقة (`R-15`)
- **الأولوية:** `P0 — عالية`
- **السبب الجذري:** `SocialHubService.sendMessage` لم تحقن أو تستدعِ `RateLimitService` إطلاقًا، كما أن `auth_rate_limits` القائم (`001`) يفتقر إلى `window_expires_at` وفهرس تنظيف ويستخدم دالة غير ذرية مقيدة بساعة واحدة (`assertAndConsumeHourlyQuota`) مما يجعله غير مناسب لحصص المراسلات عالية التكرار ومتعددة النوافذ والمعاملاتية دون تعريض أقفال المصادقة (`NFR-02`) للمخاطر.
- **الطبقات والملفات المتأثرة:** جدول `messaging_rate_limits` + `idx_messaging_rate_limits_expires` في ترحيل `008`, `RateLimitService`, `MessagingPolicyService`, `MessagesService`, `MessagingController`.
- **الحل المعماري المقترح:** إضافة جدول مخصّص خفيف **`messaging_rate_limits`** في الترحيل `008` معزول فيزيائيًا بالكامل عن `auth_rate_limits`، وتوسيع `RateLimitService` بدالتين معزولتين `assertAndConsumeMessagingQuota(exec, ...)` و`purgeExpiredMessagingBuckets(limit)` بعبارة SQL واحدة ذرية (`INSERT ... ON CONFLICT (bucket_key) DO UPDATE ... WHERE window_expires_at <= NOW() OR request_count < $3 RETURNING ...`) للنطاقات الثلاثة (`msg:burst:{userId}` 20/60s، `msg:hourly:{userId}` 300/3600s، `msg:req_daily:{userId}` 10/86400s) داخل `tx` وتحت `SAVEPOINT sp_msg_quota_insert` **بعد فحصَي `Idempotency-Key` حتميًا**، مع حساب `Retry-After` دقيق من `window_expires_at` وتنظيف دوري بدفعات مفهرسة — بلا Redis وبلا مساس بـ `auth_rate_limits` أو دوالها الـ 13 القائمة.
- **البدائل المدروسة:** (1) إعادة استخدام `auth_rate_limits` — رُفض بعد تدقيق `001_r1_identity_rbac_audit.sql` لغياب `window_expires_at` وفهرس التنظيف، وخطر مسح أقفال 24h (`NFR-02`)، وتنافس autovacuum/الكتابة المعاملاتية مع جدول المصادقة. (2) تقييد بالذاكرة المحلية (`Map`) — رُفض لأنه ينهار عبر النسخ المتعددة (`pg_notify`). (3) Redis — رُفض لعدم وجوده في المنصة.
- **آثار الحل على النظام:** حماية ذرية وموزّعة ومعزولة بالكامل عن المصادقة، مع صفر كتابة WAL على الطلبات المرفوضة بـ `429` وصفر معاقبة لإعادة المحاولة المتطابقة (`Idempotent Retries`).
- **التوافق مع البيانات والواجهات الحالية:** جدول `auth_rate_limits` ودوال `RateLimitService` الحالية (`assertNotLocked`, `recordFailure`, `clearBuckets`, `assertAndConsumeHourlyQuota`) تبقى غير ممسوسة بنسبة 100%، والجدول الجديد إضافي صرف بلا Backfill ويُحذف بأمان عند التراجع.
- **الاختبارات المثبِتة للنجاح:** اختبار تزامن متعدد (25 طلبًا متوازيًا) يثبت سماح 20 فقط ورفض الباقي بـ `429 MESSAGING_RATE_LIMITED` + `Retry-After >= 1` + اختبار إعادة محاولة بنفس `Idempotency-Key` عند الحد 20/20 تنجح بـ `200 OK` بلا استهلاك حصة + اختبار انتهاء النافذة وإعادة الضبط + اختبار تنظيف `purgeExpiredMessagingBuckets` + اختبار عزل كامل يثبت أن بلوغ حدود المراسلة لا يؤثر إطلاقًا على أقفال تسجيل الدخول/OTP في `auth_rate_limits` (`r1.integration.security.spec.ts`).
- **المخاطر المتبقية:** تنافس طفيف على صف المستخدم الواحد في `messaging_rate_limits` تحت إغراق متزامن شديد لنفس المستخدم — معزول تمامًا عن `auth_rate_limits` ومقبول عند سقف 20 رسالة/دقيقة مع صفر كتابة WAL بعد بلوغ الحد.

### `C-06` — عدم تكامل الإرسال والإشعار والأحداث داخل معاملة ACID واحدة + سباق `Idempotency-Key` لأول رسالة (`R-13`)
- **الأولوية:** `P0 — عالية`
- **السبب الجذري:** [`social-hub.service.ts:391-433`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L391-L433) ينفّذ `INSERT` ثم `notifications.emit` ثم `publishAfterCommit(undefined, ...)` كاستعلامات منفصلة ذاتية الالتزام، كما أن فحص `Idempotency-Key` قبل إنشاء/قفل المحادثة وحده لا يحمي من سباق طلبَين متزامنَين لأول رسالة لمحادثة غير موجودة بعد.
- **الطبقات والملفات المتأثرة:** `MessagesService`, `MessagingRepository`, `NotificationsService`, `MessagingEventsService`, `messages.client_message_id`, `uq_conversations_direct_pair`, `uq_messages_idempotency`.
- **الحل المعماري المقترح:** تغليف دورة الإرسال بالكامل داخل `this.db.transaction(async (tx) => ...)` بالتسلسل المقاوم للتزامن (`R-13`): (1) فحص `Idempotency` مبدئي سريع إن كانت المحادثة قائمة، (2) `INSERT INTO conversations ... ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` *(مطابقة صريحة للفهرس الجزئي في PostgreSQL 16 وPGlite)* + `SELECT ... FOR UPDATE` على المحادثة و`conversation_participants` بترتيب `ORDER BY user_id ASC`، (3) **فحص `Idempotency` ثانٍ تحت قفل `FOR UPDATE`** قبل السياسات وقبل Rate Limiting، (4) فتح `SAVEPOINT sp_msg_quota_insert` ثم استهلاك الحصة ذريًا ثم `INSERT INTO messages`، (5) سقوط آمن عند `23505` على `uq_messages_idempotency` عبر `ROLLBACK TO SAVEPOINT sp_msg_quota_insert` واسترداد الرسالة الأصلية (`200 OK`) دون إشعار أو بث أو حصة مكررة، (6) تحديث الملخصات + `notifications.emit(..., tx)` + `publishAfterCommit(tx, ...)`.
- **البدائل المدروسة:** جدول Outbox دائم + Polling Worker — أُجِّل بقرار مدروس (ADR-006) لصالح `publishAfterCommit(tx)` + `sinceId` recovery لتفادي تعقيد غير مبرر في الطوبولوجيا الحالية.
- **آثار الحل على النظام:** ضمان صفر أحداث شبحية عند `ROLLBACK`، وعزل تام لفشل Push عن التزام الرسالة، ومنع حتمي للازدواجية حتى تحت سباق متزامن لأول رسالة على الإطلاق.
- **التوافق مع البيانات والواجهات الحالية:** `clientMessageId` و`Idempotency-Key` اختياريان للعملاء القدامى، وإلزاميان من واجهة يمنا الجديدة.
- **الاختبارات المثبِتة للنجاح:** اختبار حقن فشل داخل المعاملة (0 رسائل، 0 إشعارات، 0 أحداث)؛ اختبار حقن فشل Push (بقاء الرسالة)؛ **واختبار تكامل متزامن لأول رسالة مكررة (`Promise.all` بنفس `Idempotency-Key` قبل وجود المحادثة) يثبت: محادثة واحدة، رسالة واحدة، إشعار واحد، حدث فوري واحد، واستهلاك حصة Rate Limit واحدة فقط**.
- **المخاطر المتبقية:** فقدان حدث لحظي وحيد عند انهيار الخادم مباشرة بعد `COMMIT` وقبل `emit` — مُعالَج حتميًا بـ `sinceId` recovery عند إعادة اتصال العميل.

### `C-07` — بقاء بيانات المحادثة في كاش العميل عند الحظر الثنائي
- **الأولوية:** `P0 — عالية`
- **السبب الجذري:** [`realtime.gateway.ts:847-859`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L847-L859) يُخلي غرف المنشورات والريلز والحضور فقط ولا يرسل حدث تطهير لكاش المراسلات.
- **الطبقات والملفات المتأثرة:** `packages/shared/src/realtime.ts`, `RealtimeGateway`, `realtime-client.ts`, `MessagingWorkspace.tsx`.
- **الحل المعماري المقترح:** بث `messaging.cache_purge` لغرفتَي `user:{A}` و`user:{B}` داخل `handleRoomEviction('bilateral_block')`، ومعالجته في العميل بحذف كاش المحادثة وإغلاق النافذة المفتوحة فورًا.
- **البدائل المدروسة:** الاعتماد على `404` عند محاولة الإرسال التالية فقط — رُفض لبقاء رسائل المحظور مكشوفة في الشاشة المفتوحة.
- **آثار الحل على النظام:** تطابق كامل في الأمان اللحظي بين المراسلات وبقية المنصة (المنشورات والريلز).
- **التوافق مع البيانات والواجهات الحالية:** إضافة حدث جديد متوافق عكسيًا دون تعديل أي حدث قائم.
- **الاختبارات المثبِتة للنجاح:** اختبار تكامل (خادم + عميل) يثبت استقبال الطرفين لـ `messaging.cache_purge` ومسح `queryKeys.messages.thread(peerId)` فور تنفيذ `POST /blocks/:id`.
- **المخاطر المتبقية:** انقطاع الطرف لحظة الحظر — مُعالَج بتطهير `404` في `RealtimeRecoveryCoordinator`.

### `C-08` — غياب Master-Detail للهاتف، Auto-Scroll، وحالات التحميل والأخطاء وإعادة المحاولة والمسارات
- **الأولوية:** `P1 — عالية`
- **السبب الجذري:** [`MessagesPanel`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L200-L329) يعرض `<aside>` (شاملًا 15 عضوًا) فوق `.hm-chat-card` على الهاتف، بلا `isLoading` ولا خطأ مضمّن ولا `useRef` للتمرير ولا مسار URL.
- **الطبقات والملفات المتأثرة:** `features/messaging/*`, `globals.css`, `app/page.tsx`, `app/messages/page.tsx`, `app/messages/[peerId]/page.tsx`.
- **الحل المعماري المقترح:** تصميم Master-Detail كامل للهاتف + Split-View للحاسوب + نقل الدليل إلى `NewConversationModal` + Smart Auto-Scroll + 12 حالة واجهة + مزامنة `/messages` و`/messages/[peerId]`.
- **البدائل المدروسة:** إبقاء التكديس العمودي مع Scroll-to-chat — رُفض لأنه تجربة رديئة على الهواتف ويُظهر 15 مستخدمًا عشوائيًا دائمًا.
- **آثار الحل على النظام:** تحسن جذري في سهولة الاستخدام والوصولية دون التأثير على بقية تبويبات التطبيق.
- **التوافق مع البيانات والواجهات الحالية:** الحفاظ التام على `openChatWith` و`queryKeys.messages.conversations()` وزر الريلز الأحمر.
- **الاختبارات المثبِتة للنجاح:** اختبارات وحدة لمكوّنات الواجهة والحالات الـ 12 + مصفوفة الفحص البصري الـ 10 في المتصفح الحي.
- **المخاطر المتبقية:** فروق سلوك لوحة المفاتيح بين iOS Safari وAndroid Chrome — تُختبر في مصفوفة Browser QA.

### `C-09` — تشابك المراسلات داخل `SocialHub` وحقن `ContentService`
- **الأولوية:** `P0 — متوسطة (أولوية معمارية تأسيسية)`
- **السبب الجذري:** وضع 4 نطاقات غير مترابطة في [`SocialHubController`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts)، [`SocialHubService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts)، و[`SocialHubPanels.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx).
- **الطبقات والملفات المتأثرة:** `apps/api/src/modules/messaging/*`, `apps/api/src/modules/social-hub/*`, `AppModule`, `apps/web/src/features/messaging/*`, `SocialHubPanels.tsx`.
- **الحل المعماري المقترح:** استخراج `MessagingModule` مستقلة في الخادم و`features/messaging/` في الواجهة مع إزالة اعتمادية `ContentService` وإبقاء القصص/المحفوظات/الفعاليات سليمة بالكامل.
- **البدائل المدروسة:** إبقاء المراسلات داخل `SocialHubService` وتكبير الملف فوق 1500 سطر — رُفض لارتفاع خطر الانحدارات وصعوبة الصيانة.
- **آثار الحل على النظام:** حدود نظيفة وقابلية صيانة واختبار مستقلة.
- **التوافق مع البيانات والواجهات الحالية:** zero breaking routes؛ `SocialHubPanels` يعيد تصدير `MessagesPanel` كغلاف رفيع أثناء الانتقال.
- **الاختبارات المثبِتة للنجاح:** نجاح جميع اختبارات `r4b.social-hub.spec.ts` (قصص، محفوظات، فعاليات، صور ملف شخصي) بلا أي تراجع بعد الفصل.
- **المخاطر المتبقية:** نسيان تسجيل مزوّد بـ `@Inject(...)` في `tsx watch` (esbuild) — يُمنع بفرض `@Inject(...)` الصريح على كل معامل باني وفحص `npm run typecheck` + التشغيل الحي.

### `C-10` — تصنيف إشعار الرسائل تحت `friend_requests` وتسريب مقتطف النص وعدم فتح المحادثة عند النقر
- **الأولوية:** `P1 — متوسطة`
- **السبب الجذري:** `category: 'friend_requests'` و`payload: { preview: bodyText.slice(0, 80) }` في [`social-hub.service.ts:409-410`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L409-L410)، واقتصار النقر في [`page.tsx:1163`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L1163) على `onMarkNotificationRead`.
- **الطبقات والملفات المتأثرة:** `packages/shared/src/notifications.ts`, ترحيل `notification_preferences.messages_push`, `NotificationsService`, `NotificationsController`, `MessagesService`, `page.tsx`.
- **الحل المعماري المقترح:** إضافة فئة مستقلة `'messages'` وعمود `messages_push`، إزالة مقتطف النص من `payload_json` افتراضيًا والاكتفاء بـ `{ conversationId, messageId, peerUserId, isRequest }`، وربط النقر بفتح المحادثة/صندوق الطلبات مباشرة.
- **البدائل المدروسة:** الإبقاء على `preview` داخل `payload_json` — رُفض حمايةً لخصوصية الرسائل الخاصة على شاشات القفل وجدول الإشعارات (معتمد في `PD-03 ✓`).
- **آثار الحل على النظام:** استقلال تام لتفضيلات إشعارات الرسائل وحماية خصوصية المحتوى.
- **التوافق مع البيانات والواجهات الحالية:** `messages_push DEFAULT TRUE` لا يكسر أي مستخدم حالي؛ والإشعارات القديمة تُقرأ بسلاسة.
- **الاختبارات المثبِتة للنجاح:** اختبار يثبت أن تعطيل `friendRequestsPush` لا يوقف Push للرسائل، وتعطيل `messagesPush` يوقفه، وغياب `bodyText` من `notifications.payload_json`.
- **المخاطر المتبقية:** طلب بعض المستخدمين رؤية المقتطف — يمكن إضافته لاحقًا كتفضيل اختياري (`showMessagePreviewInPush`) بعد اعتماد المنتج.

### `C-11` — نقص وظائف المراسلة الأساسية وعناصر التحكم
- **الأولوية:** `P1` (الأساسيات اليومية) و`P2` (المتقدمة)
- **السبب الجذري:** البناء الأولي في R4b كان نموذجًا تجريبيًا (`MVP`) يفتقر لإيصالات القراءة المرئية والبحث وComposer متعدد الأسطر و`maxLength`، وللمرفقات/الردود/الحذف/المجموعات.
- **الطبقات والملفات المتأثرة:** `ConversationsService`, `features/messaging/components/*`, `messaging.schemas.ts`.
- **الحل المعماري المقترح:** تنفيذ إيصالات القراءة والبحث والـ Composer متعدد الأسطر بحد 2000 حرف في **P1**، وتصميم الجداول والـ DTOs لتقبل ميزات **P2** (مرفقات، ردود، حذف 15 دقيقة، تعديل، تفاعلات، كتم/أرشفة/تثبيت، مجموعات) دون إعادة تصميم.
- **البدائل المدروسة:** إدخال كامل ميزات P2 في الإطلاق الأول — رُفض لتضخم نطاق المخاطر وزمن التسليم.
- **آثار الحل على النظام:** تسليم قيمة يومية عالية بسرعة وأمان مع مسار توسع نظيف.
- **التوافق مع البيانات والواجهات الحالية:** كامل التوافق عبر حقول اختيارية.
- **الاختبارات المثبِتة للنجاح:** اختبارات البحث (بما في ذلك التطبيع العربي)، `maxLength=2000`, عرض `✓` / `✓✓`, ورسالة متعددة الأسطر.
- **المخاطر المتبقية:** توقع المستخدمين لميزات P2 مبكرًا — يُمنع إظهار أي أزرار غير مفعّلة في P0/P1.

### `C-12` — عيوب التكامل الصغيرة والتفاصيل غير المكتملة (7 نقاط)
- **الأولوية:** `P1 — منخفضة/متوسطة`
- **السبب الجذري:** إغفالات متفرقة عبر الملفات الموثقة في القسم 9.1 من التدقيق الأساسي.
- **الطبقات والملفات المتأثرة:** `SocialPrivacyPanel.tsx:920`, `RealtimeGateway:1020`, `page.tsx:1057,1102`, `SocialHubPanels.tsx`, `Icons.tsx:167`, `i18n.ts`, `identity.service.ts:1577`.
- **الحل المعماري المقترح:** (أ) تمرير `avatarMediaId: profile.avatarMediaId` من `SocialPrivacyPanel`، (ب) رفض `restricted` في `handleDmTyping`، (ج) سقف `99+`/`9+` لـ `unreadMessagesCount`، (د) إزالة الخاصية الميتة `onUnreadChanged`، (هـ) معالجة أخطاء البحث في `NewConversationModal`، (و) قلب `SendIcon` في RTL وتوحيد `i18n`، (ز) تطبيق سياسة `anonymizeAccount` بعد قرار `PD-01`.
- **البدائل المدروسة:** تركها لمراحل لاحقة — رُفض لصغر كلفتها وأثرها الواضح على الجودة.
- **آثار الحل على النظام:** اتساق بصري وأمني تام.
- **التوافق مع البيانات والواجهات الحالية:** صفر تغييرات كاسرة.
- **الاختبارات المثبِتة للنجاح:** اختبار `dm:typing` من حساب `restricted` يعيد `delivered: false` + تحقق واجهة من `avatarMediaId` و`99+` و`i18n`.
- **المخاطر المتبقية:** شبه معدومة.

### `C-13` — غياب مستودع Git والتراجع الآمن
- **الأولوية:** `P0 — بوابة إلزامية قبل أي كود`
- **السبب الجذري:** لم يُهيّأ مجلد `.git` في جذر المشروع `c:\xampp\htdocs\the end`.
- **الطبقات والملفات المتأثرة:** حوكمة المستودع الجذري بأكمله (`.gitignore` موجود بالفعل).
- **الحل المعماري المقترح:** خطة تهيئة Git وأخذ `Baseline Commit` (تُنفَّذ يدويًا أو بموافقة صريحة في المرحلة 0 قبل أول سطر كود — **ممنوع تنفيذها في COMMAND 01**)، مع التأكد من استبعاد `.env` و`.data/` و`node_modules/` و`.next/`.
- **البدائل المدروسة:** النسخ الاحتياطي اليدوي للمجلد فقط — رُفض لافتقاده `git diff` والفروع والـ rollback الذري.
- **آثار الحل على النظام:** أمان تام للتطوير والمراجعة والتراجع.
- **التوافق مع البيانات والواجهات الحالية:** لا يغير أي ملف تطبيقي.
- **الاختبارات المثبِتة للنجاح:** `git status` نظيف و`git log -1` يثبت وجود Baseline Commit قبل فتح فرع `feat/messaging-p0`.
- **المخاطر المتبقية:** إدراج `.env` أو `.data/` بالخطأ في Commit — يُمنع بمراجعة `.gitignore` قبل `git add`.

---

## 2. سجلات القرارات المعمارية الموجزة (ADRs)

| الرمز | القرار المعتمد | البديل المرفوض وسبب الرفض |
| :--- | :--- | :--- |
| **ADR-001** | وحدة NestJS واحدة `MessagingModule` بـ 6 خدمات مركّزة + `MessagingRepository` | 5 وحدات NestJS متداخلة ← تخلق اعتماديات دائرية وتعقيدًا شكليًا في Monolith مسطّح |
| **ADR-002** | نموذج 4 جداول مراسلات معياري + دمج `request_status` في `conversation_participants` + حفظ `messages.legacy_read_at` للرسائل المرحّلة + جدول `messaging_rate_limits` المعزول + 7 فهارس متوافقة مع PGlite مفصولة القبول (2 تفرد + 4 خطط استعلام + 1 تنظيف TTL بمعايير خطة/زمن/صفحات مخصّصة دون حظر أعمى لـ `Seq Scan`) + 10 Checksums + تراجع يحجر الطلبات غير المقبولة | ترقيع `direct_messages` أو خلط اختبارات التفرد مع `EXPLAIN` أو حظر أعمى على `Seq Scan` ← يعجز عن `message_requests`/P2 ويسبب اختبارات خطط هشة على الجداول الصغيرة |
| **ADR-003** | فصل تام بين `GET` القرائي الصرف و`POST .../read` الصريح للرسائل **الواردة فقط** (`sender_user_id <> reader` + `409` للطلبات غير المقبولة) + استرداد المحادثة النشطة فقط | معامل `?markRead=` على `GET` أو السماح بتعليم رسالة أرسلها القارئ نفسه ← يخرق دلالات HTTP ويزوّر `last_read_message_id` |
| **ADR-004** | Keyset Pagination (`beforeId`/`sinceId`/Latest-First) و`BigInt` نصّي + Cursor لصندوق الوارد | `OFFSET` أو رفع `LIMIT` ← بطء وتكرار رسائل وانحراف صفحات |
| **ADR-005** | إنفاذ كامل لـ `who_can_message` في الخادم بفصل `viewerRequestStatus` عن `peerRequestState` (إخفاء `declined` سلبًا) + **قبول صريح فقط (`POST /accept` أو الصداقة؛ رفض `POST /messages` قبل القبول بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` وصفر قبول تلقائي بالرد)** + `canSend`/`sendBlockedReason` + إشعار واحد و`message_request.created` للرسالة #1 فقط و`message_request.updated` للرسائل اللاحقة | قبول تلقائي بالرد أو حقل `requestStatus` ملتبس أو إشعارات مكررة ← يتناقض مع إخفاء Composer ويسمح بالقبول العرضي ويزعج المستلم |
| **ADR-006** | `DatabaseService.transaction(tx)` + تسلسل Idempotency المقاوم لسباق أول رسالة (فحص مبدئي ← قفل `FOR UPDATE` ← فحص ثانٍ تحت القفل ← `SAVEPOINT sp_msg_quota_insert` + حصة ذرية + `INSERT` ← سقوط آمن `23505`) + جدول `messaging_rate_limits` المعزول فيزيائيًا عن `auth_rate_limits` (بلا Redis وبلا Outbox Worker الآن) + `publishAfterCommit(tx)` | إعادة استخدام `auth_rate_limits` أو فحص Idempotency وحيد قبل القفل أو إضافة Redis/ذاكرة محلية ← يعرّض أقفال `NFR-02` للخطر ويكسر سباق أول رسالة وتعدد النسخ (`pg_notify`) |
| **ADR-007** | فئة إشعارات مستقلة `'messages'` + `messages_push` + إخفاء مقتطف الرسالة افتراضيًا | إبقاء `'friend_requests'` ومقتطف 80 حرفًا ← خلط تفضيلات وتسريب خصوصية |
| **ADR-008** | بث `messaging.cache_purge` فورًا عند `bilateral_block` من `RealtimeGateway` | انتظار فشل طلب لاحق ← بقاء محتوى المحظور في الشاشة |
| **ADR-009** | استخراج `features/messaging/` + مسارات `/messages` و`/messages/[peerId]` كأغلفة رفيعة للغلاف الموحد + حفظ `queryKeys.messages.conversations()` | إعادة كتابة `page.tsx` بالكامل في خطوة واحدة ← نطاق انفجاري عالي المخاطر |
| **ADR-010** | Mobile Master-Detail كامل + إزالة دليل الـ 15 عضوًا إلى Modal مستقل + تثبيت لون زر الريلز الأحمر | تكديس عمودي على الهاتف أو تغيير لون زر الريلز ← سوء تجربة وكسر لهوية يمنا |

---

## 3. قرارات مالك المنتج المعتمدة (`PD-01` إلى `PD-05` — Approved Product Owner Decisions)

> **حالة البوابة `0B`:** **`معتمدة بالكامل (APPROVED ✓)`** — اعتُمدت القرارات الخمسة أدناه بالخيارات الهندسية الموصى بها قبل تنفيذ المرحلة `2A`.

| الرمز | القرار المعتمد | الحالة | القرار التنفيذي المعتمد |
| :--- | :--- | :---: | :--- |
| **PD-01** | سياسة رسائل الحساب بعد `anonymizeAccount` (المسار القياسي يدعم خيارَين: **الخيار أ**: مجهول الهوية للقراءة فقط، أو **الخيار ب**: محو `body_text` مع استثناء البلاغات المفتوحة؛ بينما **الخيار ج — الحذف الكامل** محفوظ كخيار **غير مدعوم صراحةً في المسار القياسي** لتعارضه مع `BR-MOD-07` و`BR-MSG-03` ومقتصر فقط على تجاوز امتثال قانوني استثنائي بشرط 0 بلاغات مفتوحة وتدقيق إلزامي) | **معتمد ✓** | **الخيار أ** (مجهول الهوية «مستخدم محذوف» للقراءة فقط، مع إبقاء «ج» خارج المسار القياسي) |
| **PD-02** | الحد الأقصى لعدد الرسائل المسموح بإرسالها في طلب مراسلة قبل قبول المستلم | **معتمد ✓** | **3 رسائل** كحد أقصى قبل القبول (مع حد يومي 10 مستلمين جدد) |
| **PD-03** | إخفاء مقتطف نص الرسالة من `notifications.payload_json` وإشعارات Push افتراضيًا لحماية الخصوصية | **معتمد ✓** | **إخفاء المقتطف افتراضيًا** («أرسل لك فلان رسالة جديدة») |
| **PD-04** | سلوك المحادثة القائمة مسبقًا إذا غيّر المستلم سياسته لاحقًا إلى `friends_only` أو أزال الصداقة | **معتمد ✓** | **الخيار أ** (قراءة فقط + `403 MESSAGING_FRIENDS_ONLY` + حجب `dm:typing` + السماح بـ `POST /read`) |
| **PD-05** | اعتماد تحديث الاختبارات الثلاثة القديمة (`r4b`, `p2`, `p4`) لتتوافق مع القراءة الصريحة `POST /read` وإنفاذ `message_requests` | **معتمد ✓** | **معتمد** للانتقال من القراءة الضمنية على `GET` إلى `POST /read` وإنفاذ `message_requests` في `Phase 2B` |

---

## 4. سجل المخاطر والمخاطر المتبقية غير المحسومة (Risk Register & Unresolved Risks)

| الخطر | الحالة | الاحتمالية | الأثر | خطة التخفيف المعتمدة |
| :--- | :---: | :---: | :---: | :--- |
| تنفيذ تعديلات برمجية قبل تهيئة Git (`C-13`) | **مُغلَق ✓ (Gate 0A — `49deb6d`)** | — | حرج | أُعيد تأسيس خط أساس Git قابل للبناء (`49deb6d` على `main` و`feat/messaging-p0-foundation`) ونُقلت النسخة الاحتياطية خارج `htdocs` بتطابق SHA-256 كامل (`0` فروقات). |
| فشل ترحيل `008` على `PGlite` أو فقدان دقة البيانات | **مُختبَر ومُثبَت ✓ (Phase 2A)** | منخفضة | عالٍ | مُختبَر فعليًا على PGlite (بالذاكرة وعلى القرص) وPostgreSQL 16.4 مع 10 Checksums وتراجع حاجز للطلبات. |
| عيوب بصرية حيّة لم تُختبر بعد بسبب غياب `chrome_devtools` MCP | **غير مختبَر حيًّا بعد** | عالية | عالٍ | بوابة مرحلتين: Gate 0C (فحص الأساس قبل بدء `2D`) + Gate 2D-Exit (فحص المصفوفة الـ 10 قبل دمج `2D`). |
| قرارات مالك المنتج (`PD-01`–`PD-05`) | **مُغلَق — معتمد ✓ (Gate 0B)** | — | — | جميع القرارات الخمسة معتمدة رسميًا (`06` §3) ولا توجد قرارات منتج معلّقة قبل `Phase 2B`. |
| احتمال فجوة قراءة تاريخية غير أحادية في بيانات إنتاجية قديمة (`dm.read_at IS NULL` قبل رسالة مقروءة) | مُراقَب | منخفضة جدًا | منخفض | الفحص #9 في Checksums يكشفها، و`legacy_read_at` يحفظ طابع كل رسالة مرحّلة بدقة. |
| تنافس صف `messaging_rate_limits` لمستخدم واحد تحت إغراق شديد متعدد النسخ وتراكم الصفوف المنتهية | مقبول ومراقَب | منخفضة | منخفض | معزول فيزيائيًا عن `auth_rate_limits` (`NFR-02`)، مع `DO UPDATE WHERE` (صفر WAL عند `429`) ومسح دوري مفهرس عبر `idx_messaging_rate_limits_expires`. |
| غياب Persistent Outbox عند فشل عملية الخادم في النافذة الفاصلة بين `COMMIT` وإرسال Push خارجي حقيقي (FCM/APNs) | مؤجّل بقرار ADR-006 | منخفضة | متوسط | استرداد `sinceId` يحفظ الموثوقية داخل التطبيق؛ ويُدرَج Outbox عند تفعيل بوابة FCM/APNs إنتاجية. |

---

## 5. تقرير المراجعة المعمارية المستقلة — الجولة الثالثة الختامية (Independent Architecture Review — Round 3 Final Consistency Correction)

أُجريت ثلاث جولات مراجعة وتدقيق مستقل عابرة للوثائق الست (`02`–`07`): حسمت الجولة الثانية القضايا العشر (`R-01`–`R-10`)، وحسمت هذه **الجولة الثالثة الختامية** القضايا الخمس المتبقية بدقة (`R-11`–`R-15`) استنادًا إلى التحقق المباشر من المخطط الفعلي في [`001_r1_identity_rbac_audit.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/001_r1_identity_rbac_audit.sql#L148-L155) و[`RateLimitService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts). **تم تتبّع أثر كل قضية عبر جميع الطبقات والوثائق المتأثرة دون أي تعديل على كود التطبيق أو إنشاء ترحيلات أو تنفيذ SQL أو تهيئة Git.**

### 5.1 مصفوفة الاتساق الشاملة العابرة للوثائق (`R-01` إلى `R-15`)

| # | القضية العابرة للوثائق | `02` (المعمارية) | `03` (البيانات والترحيل) | `04` (API والأحداث) | `05` (UI/UX) | `06` (القرارات وADRs) | `07` (خارطة الطريق) | الحالة |
| :-: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **R-01** | دلالات `request_status` للمشارك مقابل الطرف المقابل وإخفاء الرفض سلبًا | ✓ (§3.2, §4.1, §6.3) | ✓ (§3.2) | ✓ (§2.1, §2.2, §2.3, §4.1) | ✓ (§3.4, §4 #10) | ✓ (C-02, ADR-005) | ✓ (Phase 2B/2C) | **محسوم ✓** |
| **R-02** | منع إشعارات الطلبات المعلّقة المكررة وفصل `message_request.created` عن `message_request.updated` | ✓ (§4.1 خطوة 5–6) | — (لا تغيير جدول) | ✓ (§2.5, §4.1 — 8 أحداث) | ✓ (§3.4) | ✓ (C-02, ADR-005) | ✓ (Phase 2B/2C) | **محسوم ✓** |
| **R-03** | التحقق الصارم لـ `lastReadMessageId` للرسائل الواردة فقط + `409` للطلبات غير المقبولة | ✓ (§3.2, §4.1 خطوة 10) | ✓ (§3.2, §3.3) | ✓ (§2.4, §3.2) | ✓ (§3.3, §3.4) | ✓ (C-03, ADR-003) | ✓ (Phase 2B) | **محسوم ✓** |
| **R-04** | حفظ الطابع الزمني التاريخي لكل رسالة قديمة (`messages.legacy_read_at`) | — | ✓ (§2, §3.3, §5.2, §5.3) | ✓ (§2.2 قاعدة `readAt`) | — | ✓ (ADR-002) | ✓ (Phase 2A) | **محسوم ✓** |
| **R-05** | سلوك المحادثات التاريخية مع `friends_only` (`canSend`, `sendBlockedReason`, `POST /read`, `dm:typing`, `PD-04`) | ✓ (§3.2, §4.1, §6.3) | — | ✓ (§2.1, §2.2, §2.4, §2.5, §4.1) | ✓ (§3.3, §4 #12) | ✓ (C-02, PD-04) | ✓ (Phase 2B) | **محسوم ✓** |
| **R-06** | تسلسل بوابة فحص المتصفح (فصل Gate 0C خط الأساس قبل `2D` عن Gate 2D-Exit قبل الدمج) | — | — | — | ✓ (§6 مرحلتان) | ✓ (§1, §4) | ✓ (§1, §2, §3 2D, §5) | **محسوم ✓** |
| **R-07** | توحيد أسماء الفهارس وإزالة تعارض `idx_conv_part_user_inbox` و`INCLUDE` | — | ✓ (§4, §4.1, §5.1) | — | — | ✓ (C-04, ADR-002) | ✓ (Phase 2A) | **محسوم ✓** |
| **R-08** | حماية خصوصية الطلبات المعلّقة والمرفوضة عند التراجع (عزل وحجر `messaging_rollback_quarantine_messages`) | — | ✓ (§5.4) | — | — | ✓ (ADR-002, §4) | ✓ (Phase 2A) | **محسوم ✓** |
| **R-09** | اكتمال فحوصات التحقق للترحيل (حزمة 10 Checksums تشمل بصمة الصف الكامل وفروقات لكل زوج واستمرارية التسلسل) | — | ✓ (§5.3 — 10 فحوصات) | — | — | ✓ (ADR-002, §4) | ✓ (Phase 2A) | **محسوم ✓** |
| **R-10** | دلالات Rate Limiting الموزّع الذري (`Atomic Fixed-Window UPSERT` بعد `Idempotency-Key` + توحيد أكواد الأخطاء) | ✓ (§3.2, §4.1) | ✓ (§3.6 — محدَّث بـ `R-15`) | ✓ (§2.3, §2.5, §3.1, §3.2) | — | ✓ (C-05, ADR-006) | ✓ (Phase 2B) | **محسوم ✓** |
| **R-11** | توحيد خيارات `PD-01` (`anonymizeAccount`) عبر 03 و06 و07 بحفظ الخيار `ج` كغير مدعوم في المسار القياسي / تجاوز امتثال استثنائي فقط | — | ✓ (§6 جدول + `PD-01`) | — | — | ✓ (§3 `PD-01`) | ✓ (§5 سؤال 1) | **محسوم ✓** |
| **R-12** | حسم القبول الصريح لطلبات المراسلة فقط (إزالة القبول التلقائي بالرد، ورفض `POST /messages` من المستلم قبل القبول بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` + `sendBlockedReason`) | ✓ (§3.2, §4.1 خطوة 4) | — | ✓ (§2.1, §2.3, §2.5 State Machine, §3.2) | ✓ (§3.4, §4 #10) | ✓ (C-02, ADR-005) | ✓ (Phase 2B `requests-policy`) | **محسوم ✓** |
| **R-13** | إغلاق سباق `Idempotency` في أول رسالة متزامنة (فحص مبدئي ← قفل `FOR UPDATE` ← فحص ثانٍ تحت القفل ← `SAVEPOINT` + حصة + `INSERT` ← سقوط آمن `23505` + اختبار تزامن شامل) | ✓ (§3.2, §4.1 خطوة 4) | ✓ (§3.3, §4 أ) | ✓ (§2.3 التسلسل السداسي) | — | ✓ (C-06, ADR-006) | ✓ (Phase 2B `reliability-security`) | **محسوم ✓** |
| **R-14** | مطابقة الفهارس ومعايير قبولها (فصل 2 فهرس تفرد جزئي عن 4+1 فهارس خطط استعلام `EXPLAIN (ANALYZE, BUFFERS)` + إلغاء الحظر الأعمى لـ `Seq Scan` واعتماد معايير خطة وزمن وصفحات مخصّصة) | — | ✓ (§4, §4.1 جدول القبول) | — | — | ✓ (C-04, ADR-002) | ✓ (§2, §3 `Phase 2A`) | **محسوم ✓** |
| **R-15** | تدقيق `auth_rate_limits` (`001`) واعتماد جدول مخصّص `messaging_rate_limits` + `idx_messaging_rate_limits_expires` في ترحيل `008` مع عزل النطاقات وUPSERT ذري و`Retry-After` وتنظيف وتوافق خلفي 100% | ✓ (§1.1, §2, §3.2, §4.1) | ✓ (§2, §3.6, §4 ج, §5.2, §5.4) | ✓ (§2.3, §3.1) | — | ✓ (C-05, ADR-002, ADR-006, §4) | ✓ (§2, §3 `Phase 2A/2B`) | **محسوم ✓** |
| **R-16** | تصحيح هدف التعارض للفهرس الجزئي `uq_conversations_direct_pair` (`ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`) لتوافق PostgreSQL 16 وPGlite + إعادة ضبط `setval` لـ `direct_messages` عند التراجع | ✓ (§4.1 خطوة 4) | ✓ (§4.1, §5.2, §5.4) | ✓ (§2.3) | — | ✓ (C-06) | ✓ (§3 `Phase 2A`) | **محسوم ✓** |

### 5.2 سجل التعديلات الدقيق (Change Log with Exact File & Section References)

#### تعديلات الجولة الثالثة الختامية (`R-11`–`R-15`)
- **[`02_ARCHITECTURE_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/02_ARCHITECTURE_DESIGN.md):**
  - `§1.1` و`§2`: إضافة `messaging_rate_limits` إلى قرار Database Architect ومخطط قاعدة البيانات (`R-15`).
  - `§3.2`: تحديث `MessagingPolicyService` (`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` ومنع القبول بالرد + `assertAndConsumeMessagingQuota` على `messaging_rate_limits`)، `MessagesService` (التحقق الثنائي تحت `FOR UPDATE` + `SAVEPOINT` ضد `23505`)، و`MessageRequestsService` (القبول الصريح فقط) (`R-12`, `R-13`, `R-15`).
  - `§4.1` (الخطوة 4): إعادة صياغة التسلسل السداسي الكامل لمقاومة سباق أول رسالة (`Pre-Lock Fast Path` ← قفل المحادثة و`conversation_participants ORDER BY user_id ASC FOR UPDATE` ← فحص Idempotency ثانٍ تحت القفل ← فحص القبول الصريح `409` ← `SAVEPOINT sp_msg_quota_insert` + استهلاك `msg:burst`/`msg:hourly`/`msg:req_daily` على `messaging_rate_limits` ← `INSERT` + سقوط آمن `23505`) (`R-12`, `R-13`, `R-15`).
- **[`03_DATABASE_AND_MIGRATION_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md):**
  - `§2` و`§5.2` و`§5.4`: إضافة الكيان `messaging_rate_limits` إلى ER Diagram وإلى خطوة الإنشاء في `008` وخطوة الحذف النظيف `DROP TABLE IF EXISTS messaging_rate_limits` عند التراجع (`R-15`).
  - `§3.3`: توثيق ضمان `uq_messages_idempotency` مع التحقق الثنائي و`SAVEPOINT` وسقوط `23505` (`R-13`).
  - `§3.6`: استبدال افتراض إعادة استخدام `auth_rate_limits` بتدقيق فعلي لـ `001_r1_identity_rbac_audit.sql` والنطاقات الـ 13 القائمة، وتبرير الجدول المخصّص `messaging_rate_limits` وتوثيق الضمانات الست (عزل النطاقات، عبارة UPSERT الذرية مع `WHERE` وإعادة ضبط النافذة، حساب `Retry-After`، التنظيف المفهرس، التوافق الخلفي 100%) (`R-15`).
  - `§4` و`§4.1` و`§5.1`: تصنيف الفهارس السبعة في `008` إلى 3 مجموعات واضحة (2 تفرد جزئي + 4 أداء خطط استعلام + 1 تنظيف TTL)، فصل اختبارات صحة قيود التفرد عن اختبارات `EXPLAIN (ANALYZE, BUFFERS)`، إلغاء الحظر الأعمى على `Seq Scan` في الجداول الصغيرة المرافقة، ووضع جدول معايير خطة وزمن `p95` وسقف صفحات محددة لكل استعلام، وتوحيد عمود `peer_user_id` في §5.1 (`R-14`, `R-15`).
  - `§6`: تصنيف `الخيار ج` كغير مدعوم صراحةً في المسار القياسي (تجاوز امتثال قانوني استثنائي فقط بشرط 0 بلاغات مفتوحة وتدقيق إلزامي) ومطابقة صندوق قرار `PD-01` (`R-11`).
- **[`04_API_AND_EVENT_CONTRACTS.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/04_API_AND_EVENT_CONTRACTS.md):**
  - `§2.1`: إضافة `'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'` إلى قيم `sendBlockedReason` عند `viewerRequestStatus === 'pending_request'` (`R-12`).
  - `§2.3`: توثيق التسلسل السداسي المقاوم لسباق أول رسالة ومنع استهلاك الحصة المكرر وفرض `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` على `POST /messages` (`R-12`, `R-13`).
  - `§2.5`: إزالة `OR يرد برسالة` من مخطط State Machine وتثبيت قاعدة القبول الصريح فقط (`POST /accept` أو الصداقة) (`R-12`).
  - `§3.1` و`§3.2`: تحديث التخزين إلى `messaging_rate_limits` و`assertAndConsumeMessagingQuota` وبادئات `msg:burst`/`msg:hourly`/`msg:req_daily` وتوثيق العزل و`Retry-After` والتنظيف، وتوسيع وصف `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` ليشمل `POST /messages` و`POST .../read` (`R-12`, `R-15`).
- **[`05_UI_UX_SPECIFICATION.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/05_UI_UX_SPECIFICATION.md):**
  - `§3.4` و`§4 (#10)`: توثيق قاعدة القبول الصريح فقط مع `canSend: false` و`sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'` وإخفاء Composer ومنع `POST /messages` و`POST /read` حتى النقر على `[قبول المراسلة]` (`R-12`).
- **[`06_ARCHITECTURE_DECISIONS.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md) و[`07_IMPLEMENTATION_ROADMAP.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/07_IMPLEMENTATION_ROADMAP.md):**
  - تحديث `C-02`, `C-04`, `C-05`, `C-06`, `ADR-002`, `ADR-005`, `ADR-006`, `PD-01`, سجل المخاطر، مصفوفة الاتساق `R-01`–`R-15`، مخطط الاعتماديات، اختبارات `Phase 2A` (فصل 2 تفرد عن 4+1 `EXPLAIN` بلا حظر `Seq Scan` أعمى) و`Phase 2B` (اختبار `409` على رد المستلم، اختبار تزامن أول رسالة مكررة، اختبارات عزل وتنظيف `messaging_rate_limits` مقابل `auth_rate_limits`)، والسؤال 1 في `07` §5 (`R-11`–`R-15`).

#### ملخص تعديلات الجولة الثانية السابقة (`R-01`–`R-10`)
- تم الإبقاء كاملًا على جميع تعديلات الجولة الثانية الموثَّقة والمعتمدة (`viewerRequestStatus` / `peerRequestState`، إشعار وحيد لـ `message_request.created` + `message_request.updated`، القراءة للرسائل الواردة فقط، `messages.legacy_read_at`، المحادثات التاريخية مع `friends_only`، فصل `Gate 0C` عن `Gate 2D-Exit`، توحيد الفهارس وإزالة `INCLUDE`، حجر التراجع `messaging_rollback_quarantine_messages`، و10 Checksums).

### 5.3 قرار المراجعة المستقلة المحدَّث (Revised Independent Review Verdict — Round 3 & Phase 2A Revalidation)
- **الحالة النهائية للمراجعة المستقلة:** **`READY FOR IMPLEMENTATION DESIGN APPROVAL`** *(اجتازت الوثائق الست `02`–`07` المراجعة المستقلة وأُغلقت جميع التناقضات الـ 16 العابرة للوثائق `R-01`–`R-16` بالكامل مع إثبات ميداني لمخطط `auth_rate_limits` وهدف التعارض الجزئي في PostgreSQL 16، واعتُمدت جميع قرارات مالك المنتج `PD-01`–`PD-05` في البوابة `0B ✓`، وتبقى بوابات الفحص البصري `0C` و`2D-Exit` مقيدة قبل `Phase 2D` والدمج).*
