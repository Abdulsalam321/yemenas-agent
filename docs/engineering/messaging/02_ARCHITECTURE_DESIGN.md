# التصميم المعماري الشامل لوحدة المراسلات — مشروع يمنا (YAMNA)

**الوثيقة:** `docs/engineering/messaging/02_ARCHITECTURE_DESIGN.md`  
**المرحلة:** `COMMAND 01 — YAMNA MESSAGING ARCHITECTURE & PRODUCT DESIGN`  
**المرجع الإلزامي:** [`docs/engineering/messaging/01_BASELINE_AUDIT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md)  
**الوضع:** تصميم وتوثيق هندسي فقط (Zero Code Changes).

---

## 1. ملخص تنفيذي وتشكيل اللجنة الهندسية الموحّدة

تهدف هذه المعمارية إلى تحويل وحدة الرسائل الحالية (المُنفَّذة كنسخة أولية مدمجة داخل `social-hub` بجدول واحد `direct_messages`) إلى **وحدة مراسلات مستقلة وآمنة وموثوقة وقابلة للتوسع**، مبنية بالكامل فوق البنية التحتية المُثبتة في مشروع يمنا (`NestJS 10`، `Next.js 14`، `React 18`، `PostgreSQL / PGlite`، `Socket.IO 4.8.1`، `TanStack Query v5`، `DomainEventBus`، `RealtimeGateway`، `RealtimeRecoveryCoordinator`، `RebacService`، `SessionAuthenticatorService`)، **دون إضافة Redis أو بناء أنظمة موازية**.

### 1.1 مساهمة التخصصات الـ 11 وحلّ التعارضات (Principal Architect Synthesis)

| التخصص الهندسي | القرار المعماري المحوري المعتمد |
| :--- | :--- |
| **1. Principal Software Architect** | اعتماد وحدة NestJS واحدة متماسكة (`MessagingModule`) تضم خدمات متخصصة بدل 5 وحدات فرعية متداخلة، واعتماد ترحيل معياري خالٍ من فقدان البيانات، وفصل نطاق الإطلاق إلى `P0` (السلامة) ثم `P1` (التجربة اليومية) ثم `P2` (التوسع المتقدم). |
| **2. Principal Backend Architect** | فك اقتران المراسلات بالكامل عن `SocialHubController` و`SocialHubService` مع إزالة اعتمادية `ContentService`، وإبقاء القصص والمحفوظات والفعاليات بلا أي كسر. |
| **3. Database Architect** | الانتقال إلى المخطط المعياري (`conversations`, `conversation_participants`, `messages`, `message_deletions`) مع دمج حالة طلب المراسلة داخل `conversation_participants` لمنع تشتت المصدر المرجعي، وجدول مستقل لحدود معدل المراسلة (`messaging_rate_limits`) لعزلها كليًا عن `auth_rate_limits`، وضمان توافق كامل مع PostgreSQL 16 وPGlite. |
| **4. Real-Time Distributed Systems Engineer** | إعادة استخدام `DomainEventBus` + `InProcessPubSubAdapter` / `PgListenNotifyAdapter` + `RealtimeGateway`؛ وتنفيذ `publishAfterCommit(tx, ...)` داخل معاملات ACID؛ وإصلاح `RealtimeRecoveryCoordinator` ليسترد المحادثة النشطة فقط دون تغيير حالة القراءة. |
| **5. Application Security Architect** | تطبيق `RebacService` المركزي، إغلاق ثغرة `who_can_message = 'message_requests'` (صفر تسريب لقراءة أو كتابة قبل القبول)، إضافة Rate Limiting متعدد الطبقات، منع `restricted` في `dm:typing`، إخلاء كاش المحادثات فورًا عند الحظر الثنائي، ومنع تسريب مقتطف النص في الإشعارات افتراضيًا. |
| **6. API Design Specialist** | الفصل الصارم بين `GET` القرائي الصرف و`POST .../read` الصريح، وإتاحة مسارات معيارية (`/conversations/*`) مع جسر توافق خلفي مضبوط على `/messages/*`، و`Idempotency-Key` لمنع ازدواجية الإرسال. |
| **7. Performance & Reliability Engineer** | ترقيم صفحات بالمفتاح (`beforeId` للأقدم و`sinceId` للأحدث) مع جلب الأحدث أولًا دائمًا، وترقيم صفحات للمحادثات بـ Cursor، وعدّاد `totalUnread` دقيق غير مقيّد بحد 30، وفهارس مطابقة حرفيًا لـ `WHERE`/`ORDER BY` مع اشتراط `EXPLAIN ANALYZE`. |
| **8. Principal Frontend Architect** | استخراج المراسلات تدريجيًا من `SocialHubPanels.tsx` إلى `apps/web/src/features/messaging/`، الحفاظ على مفتاح الكاش المشترك `queryKeys.messages.conversations()`، إرسال تفاؤلي مع Rollback وRetry، ومزامنة المسار `/messages` و`/messages/[peerId]` بأمان. |
| **9. Senior UI/UX Product Designer** | تصميم صندوق وارد متكامل + تدفق «محادثة جديدة» منفصل + صندوق «طلبات المراسلة» + Master-Detail كامل للهاتف + Auto-Scroll ذكي + 12 حالة واجهة إلزامية + دعم RTL/LTR موحّد + الحفاظ التام على هوية يمنا وزر الريلز الأحمر الافتراضي. |
| **10. QA & Test Architecture Lead** | خطة تحديث منضبطة للاختبارات الثلاثة المرتبطة بالسلوك القديم (`r4b`, `p2`, `p4`) + مصفوفة اختبارات شاملة لوحدة المراسلات + مصفوفة فحص متصفح إلزامية قبل تنفيذ الواجهة الأمامية. |
| **11. Independent Architecture Reviewer** | تدقيق مستقل عابر للوثائق الست (موثّق في [`06_ARCHITECTURE_DECISIONS.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md)) للتحقق من غياب تضارب العقود أو Race Conditions أو كسر التوافق. |

---

## 2. المعمارية الكلية للنظام (End-to-End System Architecture)

```mermaid
flowchart TB
    subgraph WEB["@yamna/web (Next.js 14 + React 18 + TanStack Query v5)"]
        TOP["Topbar / AppSidebar / Contacts / Profile / Notifications"]
        FEAT["features/messaging/ (Inbox + Thread + Requests + NewChat)"]
        TQ["TanStack Query v5 Cache (queryKeys.messages.*)"]
        RTC["RealtimeClientManager (/realtime)"]
        REC["RealtimeRecoveryCoordinator (Active Thread + Inbox Only)"]
    end

    subgraph API["@yamna/api (NestJS 10 Modular Monolith)"]
        GUARD["AuthGuard + SessionAuthenticatorService"]
        MCTRL["MessagingController (/conversations/* + /messages/* Bridge)"]
        SHCTRL["SocialHubController (Stories / Saved / Events ONLY)"]
        subgraph MMOD["MessagingModule"]
            POL["MessagingPolicyService (ReBAC + Privacy + RateLimit)"]
            CSVC["ConversationsService"]
            MSVC["MessagesService"]
            RSVC["MessageRequestsService"]
            ESVC["MessagingEventsService"]
            REPO["MessagingRepository (SQL / ACID Tx)"]
        end
        REBAC["RebacService & AuthorizationService"]
        RL["RateLimitService"]
        NTF["NotificationsService (category: 'messages')"]
        BUS["DomainEventBus (publishAfterCommit)"]
        PUB["RealtimePubSubAdapter (InProcess / PgListenNotify)"]
        GW["RealtimeGateway (/realtime)"]
    end

    subgraph DB["PostgreSQL 16 / PGlite"]
        TBL["conversations | conversation_participants | messages | message_deletions | messaging_rate_limits"]
        NTBL["notifications | notification_preferences (messages_push)"]
        STBL["users | blocks | friendships | user_privacy_settings"]
    end

    TOP --> TQ
    FEAT --> TQ
    FEAT -->|REST + Idempotency-Key| GUARD
    REC -->|Read-Only GET sinceId| GUARD
    GUARD --> MCTRL
    MCTRL --> CSVC & MSVC & RSVC
    CSVC & MSVC & RSVC --> POL & REPO & ESVC
    POL --> REBAC & RL
    MSVC --> NTF
    REPO --> TBL
    NTF --> NTBL
    REBAC --> STBL
    ESVC --> BUS
    BUS -->|Post-COMMIT Only| PUB
    PUB --> GW
    GW -->|Socket.IO /realtime| RTC
    RTC --> TQ
```

---

## 3. تصميم الخادم الخلفي (Backend Architecture — `MessagingModule`)

### 3.1 قرار تقسيم الوحدات (حسم التعارض بين البساطة والانفصال)
بعد دراسة المقترح الأولي (`ConversationsModule`, `MessagesModule`, `MessageRequestsModule` كوحدات NestJS فرعية مستقلة)، **قرّرت اللجنة اعتماد وحدة NestJS واحدة نظيفة هي `MessagingModule`** بدل 3 وحدات فرعية متشابكة، وذلك للأسباب الهندسية التالية:
1. بنية `@yamna/api` الحالية في [`AppModule`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts) تعتمد أسلوب Modular Monolith مسطّح وبسيط؛ وتقسيم المراسلات إلى 3 Modules مترابطة دوريًا (لأن `MessagesService` يحتاج إنشاء المحادثة والتحقق من حالة طلب المراسلة، و`MessageRequestsService` يحتاج تحديث المحادثة وبث الأحداث) سيخلق اعتماديات دائرية (`forwardRef`) وتعقيدًا شكليًا لا قيمة له.
2. الفصل الحقيقي المطلوب هو **فصل المسؤوليات على مستوى الخدمات والطبقة المستودعية (Service & Repository Boundaries)** داخل مجلد واحد مستقل: `apps/api/src/modules/messaging/`.

### 3.2 الهيكل المستهدف لوحدة `apps/api/src/modules/messaging/`

| المكوّن | المسؤولية الواحدة والحدود الصارمة | الاعتماديات المسموحة فقط |
| :--- | :--- | :--- |
| **`messaging.module.ts`** | تجميع المتحكم والخدمات وتصدير `MessagingPolicyService` / `MessagingEventsService` عند الحاجة، دون أي اعتماد على `ContentService` أو `SocialHubService`. | `DatabaseService`, `AuthorizationService`, `RebacService`, `RateLimitService`, `NotificationsService`, `DomainEventBus`, `AuthGuard` |
| **`messaging.controller.ts`** | استقبال طلبات HTTP، التحقق الأولي عبر Zod (`messaging.schemas.ts`)، استخراج `Idempotency-Key`، استدعاء الخدمات، وتغليف المخرجات عبر `withMeta()`. يستضيف المسارات المعيارية (`/conversations/*`) وجسر التوافق (`/messages/*`). | `ConversationsService`, `MessagesService`, `MessageRequestsService` |
| **`messaging.repository.ts`** | طبقة الوصول للبيانات (SQL فقط — بدون منطق أعمال). تنفّذ الاستعلامات المفهرسة لـ `conversations`, `conversation_participants`, `messages`, `message_deletions` على `DbExecutor` (يدعم `tx` و`db`). | `DatabaseService` |
| **`messaging-policy.service.ts`** | بوابة السياسات والأمان المركزية للمراسلة: (1) فحص حالة الحساب عبر `AuthorizationService`، (2) فحص الرؤية والحظر الثنائي عبر `RebacService.resolveVisibleTarget`، (3) حسم سياسة `who_can_message` (`everyone` / `friends_only` / `message_requests`) وتحديد `request_status` لكل طرف وحقول `canSend` / `sendBlockedReason` (بما فيها منع المستلم من الرد قبل القبول الصريح بـ `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`)، (4) الترقية التلقائية للمحادثة عند تحقق الصداقة (`isFriend === true`) دون اقتران بـ `SocialGraphService`، (5) تطبيق حدود المعدل الموزّعة عبر `RateLimitService.assertAndConsumeMessagingQuota` على الجدول المخصّص `messaging_rate_limits`، (6) فحص صلاحية `dm:typing` (منع `restricted` والطلبات غير المقبولة و`friends_only`). | `AuthorizationService`, `RebacService`, `RateLimitService`, `MessagingRepository` |
| **`conversations.service.ts`** | سرد صندوق الوارد (`folder='inbox'`) والطلبات (`folder='requests'`) بـ Cursor Pagination، البحث في المحادثات، حساب `totalUnread` و`pendingRequestsCount` بدقة شاملة، فتح أو تهيئة محادثة 1:1 (Find-or-Create آمن ضد التزامن)، وتنفيذ القراءة الصريحة `markRead(lastReadMessageId)` للرسائل **الواردة فقط** مع التحقق من حالة `accepted`. | `DatabaseService`, `MessagingRepository`, `MessagingPolicyService`, `MessagingEventsService` |
| **`messages.service.ts`** | جلب رسائل المحادثة (`beforeId` للأقدم، `sinceId` للأحدث، افتراضيًا أحدث `limit=40` معكوسة تصاعديًا — **قرائي 100% بلا أي تعديل لـ `read_at`**)، وإرسال الرسالة داخل معاملة ACID واحدة بتسلسل Idempotency ثنائي التحقق (قبل القفل وتحت قفل `FOR UPDATE`) مع شبكة أمان `SAVEPOINT` ضد `23505` **قبل** استهلاك حصة Rate Limiting وإصدار إشعار واحد فقط للطلب المعلّق ونشر الحدث بعد الالتزام. | `DatabaseService`, `MessagingRepository`, `MessagingPolicyService`, `MessagingEventsService`, `NotificationsService` |
| **`message-requests.service.ts`** | إدارة دورة حياة طلبات المراسلة بقاعدة **القبول الصريح فقط** (`POST /accept` أو الترقية التلقائية عند تحقق الصداقة — لا يوجد قبول تلقائي بالرد): قبول الطلب (`pending_request -> accepted` مع خيار `markAsRead` افتراضي `true`) ورفضه (`pending_request -> declined`) مع بث الأحداث وتحديث العدادات. *(ملاحظة: الحظر من داخل الطلب يستدعي مباشرةً مسار `POST /api/v1/blocks/:senderId` القائم دون حقن `SocialGraphService` هنا لتفادي الاقتران).* | `DatabaseService`, `MessagingRepository`, `MessagingPolicyService`, `MessagingEventsService` |
| **`messaging-events.service.ts`** | طبقة تجميع وبناء أغلفة الأحداث الفورية ونشرها حصريًا عبر `DomainEventBus.publishAfterCommit(tx, ...)` (توحيد أسماء الغرف `user:{id}` وبناء الحمولات المحمية بحجم < 7.5 KB). | `DomainEventBus` |
| **`messaging.schemas.ts`** | مخططات Zod الصارمة (`.strict()`) لـ `sendMessage`, `markRead`, `listConversationsQuery`, `listMessagesQuery`, `respondRequest`. | `zod` |

### 3.3 فك الارتباط عن `SocialHub` والحفاظ الكامل على وظائفه
- تبقى في [`SocialHubController`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts) و[`SocialHubService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts) حصريًا ثلاث وظائف بلا تغيير على عقودها:
  1. **القصص (`stories`)**: `POST /stories`, `GET /stories`, `POST /stories/:storyId/view`, `DELETE /stories/:storyId`.
  2. **المنشورات المحفوظة (`saved_posts`)**: `POST /posts/:postId/save`, `DELETE /posts/:postId/save`, `GET /saved-posts`.
  3. **الفعاليات (`events`)**: `POST /events`, `GET /events`, `POST /events/:eventId/rsvp`.
- تُنقل مسارات `GET /messages/conversations` و`GET /messages/:peerUserId` و`POST /messages/:peerUserId` من `SocialHubController` إلى `MessagingController` بنفس البادئة `/api/v1`؛ بالتالي لا يتغير أي عنوان URL قائم في النظام، بينما يتخلص مسار المراسلات نهائيًا من اعتمادية `ContentService`، وتتخلص `SocialHubService` من 195 سطرًا من منطق المراسلة ومن اعتمادية `DomainEventBus` و`NotificationsService` (التي كانت تُستخدم فقط في `sendMessage` — بعد التأكد من عدم استخدامها في القصص أو الفعاليات).

### 3.4 مصفوفة معالجة حالات الحسابات (Account Lifecycle Policy Matrix)

| حالة الحساب (`account_status`) | قراءة المحادثات والرسائل | إرسال رسالة (`POST`) | تعليم القراءة (`POST /read`) | الكتابة اللحظية (`dm:typing`) | الظهور كطرف مقابل لغيره |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `active` | مسموح | مسموح (وفق ReBAC و`who_can_message`) | مسموح | مسموح (للمحادثات المقبولة فقط) | مرئي |
| `restricted` (تقييد مؤقت) | مسموح (`read`) | **مرفوض** (`403 ACCOUNT_RESTRICTED`) | مسموح (`read` — اختياري/قراءة فقط) | **مرفوض بصمت** (`delivered: false`) | مرئي (يستقبل، لا يرسل) |
| `pending_verification` | **مرفوض** (`403 ACCOUNT_NOT_VERIFIED`) | **مرفوض** (`403`) | **مرفوض** (`403`) | **مرفوض** (يرفض المصادقة/البوابة) | مخفي (`404`) |
| `deactivated` | **مرفوض** (`403 ACCOUNT_DEACTIVATED`) | **مرفوض** (`403`) | **مرفوض** (`403`) | **مرفوض** (فصل الجلسة) | مخفي (`404`) |
| `suspended` | **مرفوض** (`403 ACCOUNT_SUSPENDED`) | **مرفوض** (`403`) | **مرفوض** (`403`) | **مرفوض** (فصل فوري للاتصال) | مخفي (`404`) |
| `deleted_anonymized` | **مرفوض** (`403 ACCOUNT_DELETED`) | **مرفوض** (`403`) | **مرفوض** (`403`) | **مرفوض** (فصل فوري للاتصال) | يخضع لقرار الاحتفاظ (راجع الوثيقة 03) |

---

## 4. سلامة المعاملات، الاعتمادية، والأحداث الفورية

### 4.1 دورة الإرسال الذرية (10 خطوات موثوقة — ترتيب حاسم لـ Idempotency وRate Limiting والإشعارات)
1. **المصادقة:** `AuthGuard` يستدعي `SessionAuthenticatorService.authenticateAccessToken()` (HS256 + `security_version` + `user_sessions` + حالة الحساب).
2. **التحقق من المدخلات:** `sendMessageSchema.parse(body)` + فحص `peerUserId`/`conversationId` + استخراج `Idempotency-Key` (من `body.clientMessageId` أو ترويسة `Idempotency-Key`).
3. **السياسات والحظر الأولية:** `MessagingPolicyService.assertCanSend()` يتحقق من `accountStatus === 'active'`، منع مراسلة النفس (`409 SELF_MESSAGE_FORBIDDEN`)، `RebacService.resolveVisibleTarget` (حظر ثنائي + حالة الطرف المقابل → `404 USER_NOT_FOUND` غير مميّز)، وسياسة المستلم `who_can_message` (`friends_only` → `403 MESSAGING_FRIENDS_ONLY` حتى للمحادثات السابقة وفق الافتراضي الموصى به في `PD-04`؛ مع الترقية التلقائية إلى `accepted` إن تحقق `isFriend === true`).
4. **المعاملة الذرية (`this.db.transaction(async (tx) => ...)`) — التسلسل الحتمي المقاوم لسباق أول رسالة (`R-13`):**
   - **أولًا — فحص `Idempotency` المبدئي السريع (Pre-Lock Fast Path):** إذا توفّر `clientMessageId` وكانت المحادثة قائمة مسبقًا (عبر `conversationId` أو بحث سريع بـ `direct_pair_key`) ووُجد صف مطابق لـ `(conversation_id, sender_user_id, client_message_id)`، يُعاد السجل المحفوظ فورًا بحالة `200 OK` **بصفر أقفال وبصفر استهلاك لحصة Rate Limiting** وبصفر إشعار أو بث.
   - **ثانيًا — تهيئة أو قفل المحادثة والمشاركين لتسلسل الطلبات المتزامنة:**
     - `INSERT INTO conversations (..., direct_pair_key) ... ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` *(الشرط `WHERE conversation_type = 'direct'` إلزامي في PostgreSQL 16 وPGlite لمطابقة الفهرس الجزئي `uq_conversations_direct_pair` وتجنب خطأ `42P10`).*
     - `SELECT * FROM conversations WHERE direct_pair_key = $1 AND conversation_type = 'direct' FOR UPDATE` (يسلسل جميع محاولات أول رسالة متزامنة لنفس الزوج).
     - `INSERT INTO conversation_participants ... ON CONFLICT (conversation_id, user_id) DO NOTHING` للطرفين، ثم `SELECT * FROM conversation_participants WHERE conversation_id = $1 ORDER BY user_id ASC FOR UPDATE` (الترتيب التصاعدي لـ `user_id` يمنع أي Deadlock).
   - **ثالثًا — فحص `Idempotency` الثاني تحت قفل `FOR UPDATE` (حاسم ضد سباق أول رسالة المتزامنة):**
     - فور امتلاك القفل، وقبل فحص سقف الرسائل وقبل استهلاك أي حصة Rate Limiting، يُعاد تنفيذ `SELECT ... FROM messages WHERE conversation_id = $convId AND sender_user_id = $senderId AND client_message_id = $clientMessageId`.
     - إذا أدرج الطلب المتزامن الفائز الرسالة والتزم بها قبل انتقال القفل إلى هذا الطلب، يُعاد السجل الأصلي فورًا بحالة **`200 OK`** **بصفر استهلاك حصة Rate Limiting، صفر إشعار، صفر حدث فوري، وصفر إدراج مكرر**.
   - **رابعًا — فحص حالة الطلب والقبول الصريح والرفض وسقف الرسائل (`R-12`):**
     - إن كان صف **المُرسِل نفسه (`viewerRequestStatus`)** هو `'pending_request'` (أي أن المستلم يحاول الرد مباشرة عبر API قبل النقر على قبول) ← يُرفض فورًا بـ **`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`** (**لا يوجد قبول تلقائي بالرد**؛ يجب استدعاء `POST /accept` صراحةً أو تحقق الصداقة).
     - إن كان صف أي من الطرفين `'declined'` (وليسا صديقين) ← **`403 MESSAGE_REQUEST_DECLINED`**.
     - إن كان صف المستلم `'pending_request'` وكان عدد رسائل المرسل داخل الطلب ≥ `3` ← **`403 MESSAGE_REQUEST_PENDING_LIMIT`**.
   - **خامسًا — فتح `SAVEPOINT` واستهلاك حصص Rate Limiting الموزّعة ذريًا على جدول `messaging_rate_limits` المخصّص (`R-15`):**
     - تنفيذ `SAVEPOINT sp_msg_quota_insert` ثم استدعاء `RateLimitService.assertAndConsumeMessagingQuota(tx, ...)` بترتيب حتمي ثابت (منعًا للـ Deadlock) على الجدول المستقل **`messaging_rate_limits`** (معزول فيزيائيًا بالكامل عن `auth_rate_limits` — نافذة ثابتة ذرية `Atomic Fixed-Window UPSERT` مع `window_expires_at`، آمنة عبر النسخ المتعددة `pg_notify` وPGlite بلا Redis):
       - حد الاندفاع: 20 رسالة / 60 ثانية (`msg:burst:{userId}`).
       - حد الساعة: 300 رسالة / 3600 ثانية (`msg:hourly:{userId}`).
       - حد طلبات المراسلة الجديدة (فقط عند `isNewPendingRequest === true`): 10 محادثات طلب جديدة / 86400 ثانية (`msg:req_daily:{userId}`).
     - *(عند تجاوز أي حد يُلغى `tx` بالكامل فتُعكس أي حصة سابقة في نفس المحاولة ولا يُترك أي صف محادثة فارغ).*
   - **سادسًا — إدراج الرسالة مع شبكة أمان `23505` وتحديث الملخصات:**
     - تنفيذ `INSERT INTO messages (...) RETURNING *`.
     - **آلية السقوط الآمن عند `SQLSTATE 23505` على `uq_messages_idempotency`:** في الحالة الدفاعية النادرة لوقوع تصادم قيد التفرد، يُنفَّذ `ROLLBACK TO SAVEPOINT sp_msg_quota_insert` (مما يعكس أيضًا استهلاك الحصة في الطلب الخاسر!)، ثم `SELECT` للرسالة الأصلية الملتزَم بها وإرجاعها بحالة **`200 OK`** دون تحديث ملخصات المحادثة أو إصدار إشعار أو بث حدث.
     - عند نجاح الإدراج: `RELEASE SAVEPOINT sp_msg_quota_insert` ثم تحديث `conversations.last_message_id/last_message_at` وتحديث `conversation_participants.last_activity_msg_id/last_activity_at` للطرفين وزيادة `unread_count = unread_count + 1` على صف المستلم ذريًا.
5. **تسجيل الإشعار داخل نفس المعاملة (`tx`) — قاعدة منع إشعارات الطلبات المكررة:**
   - للمحادثة المقبولة (`recipient.request_status === 'accepted'`): استدعاء `NotificationsService.emit({ recipientUserId, actorUserId, notificationType: DIRECT_MESSAGE_RECEIVED, category: 'messages', payload: { conversationId, messageId, peerUserId: auth.userId, isRequest: false } }, tx)`.
   - لطلب المراسلة الجديد **فقط** (`isNewPendingRequest === true` — الرسالة رقم 1): استدعاء `NotificationsService.emit({ ..., isRequest: true }, tx)` **مرة واحدة فقط**.
   - للرسائل اللاحقة داخل طلب لم يُقبل بعد (`isFollowUpInPendingRequest === true` — الرسالتان 2 و3): **لا يُستدعى `NotificationsService.emit()` نهائيًا** (صفر إشعارات مكررة داخل التطبيق أو Push).
6. **تسجيل أحداث البث بعد الالتزام (`publishAfterCommit(tx, ...)`):**
   - للمحادثة المقبولة: يبث `dm.created` إلى `user:{senderId}` و`user:{recipientId}`.
   - لطلب المراسلة الأول (`isNewPendingRequest`): يبث `dm.created` (بـ `peerRequestState: 'pending'`) إلى `user:{senderId}`، ويبث **`message_request.created`** إلى `user:{recipientId}` (مرة واحدة فقط).
   - للرسالة اللاحقة في طلب معلّق (`isFollowUpInPendingRequest`): يبث `dm.created` إلى `user:{senderId}`، ويبث **`message_request.updated`** إلى `user:{recipientId}` (لتحديث قائمة الطلبات أو نافذة الطلب المفتوحة دون تلويث الصندوق الوارد).
7. **الالتزام (`COMMIT`) وفك القفل:** تُحرَّر اتصال Pool / `pgliteLock` ثم تُنفَّذ `afterCommitCallbacks` بالتتابع المعزول؛ وعند أي `ROLLBACK` تُلغى الحصص المستهلكة داخل `tx` والإشعار والأحداث بالكامل.
8. **عزل فشل الإشعارات الفورية (Push / PubSub):** `DatabaseService.executeAfterCommitCallbacks` يعزل أي استثناء في Push أو PubSub ويُسجّله في `RealtimeTelemetryService` دون إبطال المعاملة المُلتزَم بها أبدًا ودون فقد الرسالة المحفوظة.
9. **الاستجابة والتحديث في العميل:** يُعيد الخادم `201 Created` (أو `200 OK` عند مطابقة `Idempotency-Key`) مع `DirectMessageDto` (شاملًا `clientMessageId`) و`meta` الشاملة لـ `viewerRequestStatus` و`peerRequestState` و`canSend`، ويطابق العميل الرسالة التفاؤلية عبر `id` و`clientMessageId`.
10. **تسليم إيصال القراءة الصريح المنفصل:** لا يتم أبدًا أثناء `GET`؛ بل فقط عبر `POST .../read` بـ `lastReadMessageId` لرسالة **واردة من الطرف المقابل حصرًا**، وفقط عندما `viewerRequestStatus === 'accepted'` (بما في ذلك المحادثات التاريخية التي تحولت لقراءة فقط بعد `friends_only` لتصفير شارة غير المقروء لدى القارئ).

### 4.2 تقييم `Transaction + publishAfterCommit(tx)` مقابل `Persistent Outbox`
- **القرار المعتمد للمرحلتين P0 وP1:** الاكتفاء بـ **`DatabaseService.transaction(tx)` + `DomainEventBus.publishAfterCommit(tx)` + استرداد `sinceId`** (دون إنشاء جدول Outbox وWorker إضافي الآن).
- **التبرير الهندسي:**
  1. `DatabaseService` يوفر بالفعل ضمانًا معاملاتيًا مؤكدًا باختبارات P0-D/P2: أي `ROLLBACK` يلغي الأحداث تمامًا، وأي فشل في `afterCommit` لا يمس البيانات المحفوظة.
  2. في حال تعطل العملية لحظة بين `COMMIT` و`socket.emit`، فإن إعادة الاتصال + `RealtimeRecoveryCoordinator` عبر `sinceId` يسترد كل الرسائل المفقودة حتميًا من جدول `messages` المرجعي.
  3. وجود Worker دوري لقراءة Outbox سيزيد الضغط غير المبرر على `PGlite` أحادي القفل في التطوير ويزيد التعقيد التشغيلي في الإنتاج دون فائدة ملموسة في الطوبولوجيا الحالية.
- **شرط الترقية المستقبلي إلى Persistent Outbox:** عند ربط بوابات Push خارجية (FCM/APNs حقيقية عبر HTTP) تتطلب إعادة محاولة مضمونة عبر إعادة تشغيل الخادم (At-Least-Once across crashes)، أو عند فصل خدمات مصغّرة مستقلة عبر Broker خارجي.

---

## 5. معمارية الإشعارات والخصوصية (Notification Decoupling)

| الجانب | الوضع الحالي المَعيب | التصميم المستهدف |
| :--- | :--- | :--- |
| **التصنيف (`NotificationCategory`)** | `category: 'friend_requests'` (مختلط مع طلبات الصداقة) | فئة مستقلة جديدة: `'messages'` في [`packages/shared/src/notifications.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/notifications.ts). |
| **تفضيلات المستخدم (`notification_preferences`)** | لا يوجد عمود مخصص للرسائل | عمود جديد: `messages_push BOOLEAN NOT NULL DEFAULT TRUE` (مع افتراضي `true` في `DEFAULT_NOTIFICATION_PREFS` وتحديث `updatePrefsSchema` وواجهة التفضيلات). |
| **محتوى `payload_json`** | `{ preview: bodyText.slice(0, 80) }` (تسريب نص خاص في جدول الإشعارات وPush) | **خيار افتراضي محافظ للخصوصية:** `{ conversationId, messageId, peerUserId, isRequest }` **بلا نص الرسالة**، مع عرض صياغة عامة («أرسل لك فلان رسالة جديدة» / «أرسل لك فلان طلب مراسلة»). (إتاحة المقتطف اختياريًا لاحقًا يتطلب موافقة مالك المنتج وتفضيل مستخدم صريح). |
| **إشعار طلبات المراسلة** | غير مميّز؛ يضرب الإشعارات كرسالة عادية | نوع/وسم واضح (`isRequest: true`) وإشعار واحد فقط عند إنشاء طلب المراسلة الأول (لا يُزعج المستلم بدفع متكرر لكل رسالة داخل طلب لم يُقبل بعد). |
| **النقر على الإشعار في الواجهة** | يعلّم الإشعار كمقروء فقط ولا ينتقل للمحادثة | يعلّم الإشعار كمقروء **ويفتح المحادثة المعنية مباشرة** عبر `openChatWith` (أو صندوق الطلبات إذا كان `isRequest: true`). |

**أثر إضافة `messages` على المنظومة:**
1. `packages/shared/src/notifications.ts`: إضافة `'messages'` إلى `NotificationCategory` و`messagesPush: boolean` إلى `NotificationPreferencesDTO`.
2. ترحيل قاعدة البيانات (المرحلة 02): `ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS messages_push BOOLEAN NOT NULL DEFAULT TRUE;`.
3. `NotificationsService` و`NotificationsController`: ربط `category === 'messages'` بـ `prefs.messagesPush`، وتحديث `getPreferencesByUserId` و`updatePreferences` و`updatePrefsSchema`.
4. واجهة التفضيلات في `page.tsx`: إضافة مفتاح «الرسائل المباشرة / Direct Messages» + معالج النقر على إشعار `DIRECT_MESSAGE_RECEIVED`.
5. اختبارات `p0b.notifications-privacy.spec.ts` و`apps/web/tests/notifications.test.ts`: التحقق من أن تعطيل `friendRequestsPush` لا يوقف `messagesPush` والعكس.

---

## 6. معمارية الواجهة الأمامية (Frontend Architecture)

### 6.1 الاستخراج التدريجي من `SocialHubPanels.tsx`
تُفصل وحدة المراسلات إلى مجلد مخصص بمسؤوليات حقيقية غير متضخمة تحت `apps/web/src/features/messaging/`:

```text
apps/web/src/features/messaging/
├── types.ts                        # ConversationItem, MessageItem, OptimisticMessage, MessagingFolder
├── messaging.api.ts                # دوال API الموحّدة (listConversations, getMessages, sendMessage, markRead, respondRequest, searchUsers)
├── messaging.queries.ts            # Hooks لـ TanStack Query v5 (useConversations, useMessageThread, useSendMessage, useMarkRead, useRespondRequest)
├── useActiveConversation.ts        # تسجيل المحادثة النشطة لـ Recovery ومنع القراءة الخلفية + Auto-Read عند الظهور النشط
├── MessagingWorkspace.tsx          # الغلاف المستجيب (Desktop Split / Mobile Master-Detail + Offline/Reconnect banner)
├── components/
│   ├── ConversationList.tsx        # صندوق الوارد + البحث + الفلاتر (الكل/غير مقروء/الطلبات) + زر محادثة جديدة
│   ├── ConversationThread.tsx      # رأس المحادثة + Timeline + فواصل التاريخ + Smart Auto-Scroll + حظر/صلاحيات
│   ├── MessageBubble.tsx           # فقاعة الرسالة + حالة الإرسال (pending/sent/read/failed) + زر إعادة المحاولة
│   ├── MessageComposer.tsx         # Textarea متعدد الأسطر + عدّاد 2000 حرف + Typing emit
│   ├── MessageRequestBanner.tsx    # شريط قبول / رفض / حظر داخل طلب المراسلة
│   ├── NewConversationModal.tsx    # تدفق مستقل للبحث عن الأعضاء وبدء محادثة (يستبدل قائمة 15 عضوًا الثابتة)
│   └── MessagingStates.tsx         # حالات Skeleton والتحميل والأخطاء المضمّنة وإعادة المحاولة والفراغ
```

- **توافق مؤقت أثناء الانتقال:** يحتفظ [`SocialHubPanels.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx) بـ `EventsPanel` و`SavedPostsPanel` دون مساس، ويعيد تصدير `MessagesPanel` كغلاف رفيع (Thin Wrapper) يوجّه إلى `MessagingWorkspace` حتى اكتمال تحديث استيرادات `page.tsx`.

### 6.2 استراتيجية المسارات (`/messages` و`/messages/[peerId]`)
بعد فحص بنية [`apps/web/src/app/page.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx) (التي تحتوي كامل حالة المصادقة والتبويبات وTopbar وSidebar محليًا)، توجد ملاحظة معمارية جوهرية: إنشاء مسار Next.js مستقل `/messages` دون رفع حالة الجلسة والغلاف (`AppShell`) سيؤدي إلى فقدان الشريط العلوي والجانبي أو إعادة تحميل الجلسة!
- **القرار المعتمد (تدريجي من مرحلتين متناسقتين):**
  - **في P1 (مضمون بدون إعادة هيكلة `page.tsx` بالكامل):** مزامنة URL حقيقية عبر `window.history.pushState` / `popstate` + مسارات Next.js رفيعة `apps/web/src/app/messages/page.tsx` و`apps/web/src/app/messages/[peerId]/page.tsx` تعيد تصيير نفس غلاف `YamnaHomePage` مع `initialTab="messages"` و`initialPeerId={params.peerId}`!
  - **النتيجة:**
    1. الروابط العميقة `/messages` و`/messages/42` تعمل فورًا عند التحديث (`F5`) أو المشاركة.
    2. زر الرجوع في المتصفح والهاتف يعمل بسلاسة بين قائمة المحادثات والمحادثة المفتوحة.
    3. تبقى جميع مداخل المحادثة الحالية (`Topbar`، `AppSidebar`، `FeedContentPanel` جهات الاتصال، `SocialPrivacyPanel` زر «رسالة» بعد إصلاح تمرير `avatarMediaId`، وإشعارات الرسائل) تعمل عبر دالة موحّدة `openChatWith(peer)`.

### 6.3 قواعد إدارة الكاش في TanStack Query v5
- **الحفاظ على المفتاح المشترك:** يبقى `queryKeys.messages.conversations()` مشتركًا بين Topbar و`AppSidebar` و`ConversationList` (`folder='inbox'`) بحيث لا ينتج أي طلب مكرر (الحفاظ على اختبار `query-layer.test.ts` رقم 7).
- **المفاتيح الموسّعة المتوافقة:**
  - `queryKeys.messages.conversations()` → صندوق الوارد الأساسي (`meta.unreadCount` + `meta.pendingRequestsCount`).
  - `queryKeys.messages.requests()` → صندوق طلبات المراسلة (`['messages', 'requests']`).
  - `queryKeys.messages.thread(peerId)` → مصفوفة مسطحة مرتّبة تصاعديًا بـ `BigInt(id)` من `DirectMessageDto[]` (تُدمَج فيها صفحات `beforeId` الأقدم في البداية وصفحات `sinceId` وأحداث `dm.created` في النهاية عبر دالة دمج موحّدة بلا تكرار) — **وهو ما يحافظ على توافق 100% مع `realtime-client.ts` و`realtime-recovery.ts` واختباراتهما القائمة دون مخاطر ازدواجية عبر صفحات `InfiniteData`!**
  - `queryKeys.messages.threadMeta(peerId)` → بيانات وصفية منفصلة للخيط متطابقة حرفيًا مع `meta` في الوثيقة 04 (`{ conversationId, viewerRequestStatus, peerRequestState, canSend, sendBlockedReason, peerCanReceiveTyping, pendingMessagesCount, pendingMessagesLimit, hasMoreOlder, beforeCursor, hasMoreNewer, lastReadMessageIdByPeer }`).
- **التحديث التفاؤلي (Optimistic Updates) والتراجع (Rollback):**
  - عند الضغط على «إرسال»، تُضاف فورًا رسالة مؤقتة بـ `clientMessageId` (UUID v4) وحالة `localStatus: 'sending'` إلى نهاية خيط المحادثة.
  - عند نجاح `POST` (أو وصول `dm.created` بنفس `clientMessageId` أولًا — أيهما أسبق!) تُستبدل الرسالة المؤقتة بالسجل الرسمي من الخادم بدون وميض أو تكرار.
  - عند فشل الشبكة أو الخادم، تتحول الرسالة إلى `localStatus: 'failed'` مع زر «إعادة المحاولة» (يعيد الإرسال بنفس `clientMessageId` و`Idempotency-Key` لمنع الازدواجية!) وزر «حذف المسودة»، ولا تُمسح بيانات المستخدم.
- **إلغاء الطلبات وتنظيف الجلسة:**
  - كل دالة في `messaging.api.ts` تمرّر `AbortSignal` من TanStack Query.
  - عند تسجيل الخروج أو تبديل الحساب: يستدعي `clearUserQueryCache(queryClient)` مسحًا فوريًا لكل مفاتيح `['messages', ...]`, ويُصفّر `activeConversationRef` و`typingPeers`.
- **استرداد المحادثة النشطة فقط (Active Conversation Recovery):**
  - يسجّل `useActiveConversation` معرّف المحادثة المفتوحة حاليًا فقط في `RealtimeRecoveryCoordinator.setActiveThreadPeerId(peerId | null)`.
  - عند `reconnect` / `visibilitychange` / `online`، يجلب المنسّق `?sinceId=` **للمحادثة النشطة المفتوحة فقط** (وإذا فشل بـ `403/404` يطهر الكاش فورًا)، بينما يُحدّث بقية المحادثات عبر إبطال خفيف لـ `queryKeys.messages.conversations()` فقط — **دون لمس `read_at` نهائيًا**.
