# عقود واجهات البرمجة (REST API) وأحداث البث الفوري (Socket.IO) — وحدة المراسلات (YAMNA)

**الوثيقة:** `docs/engineering/messaging/04_API_AND_EVENT_CONTRACTS.md`  
**المرحلة:** `COMMAND 01 — YAMNA MESSAGING ARCHITECTURE & PRODUCT DESIGN`  
**المرجع الإلزامي:** [`01_BASELINE_AUDIT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md)، [`02_ARCHITECTURE_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/02_ARCHITECTURE_DESIGN.md)، [`03_DATABASE_AND_MIGRATION_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md)  
**الوضع:** تصميم عقود فقط (لم تُغيّر أي نقطة نهاية فعليًا).

---

## 1. مبادئ تصميم العقود (API Invariants)

1. **البادئة والغلاف الموحّد:** جميع مسارات REST تحت `/api/v1` ومغلفة عبر `ResponseEnvelopeInterceptor`:
   - نجاح: `{ ok: true, data: T, meta: { requestId, ... } }`
   - خطأ: `{ ok: false, error: { code, message, messageAr, details?, retryAfterSeconds? }, meta: { requestId } }`
2. **أمان `BIGINT` في JavaScript:** جميع المعرّفات الرقمية (`id`, `conversationId`, `senderUserId`, `recipientUserId`, `lastReadMessageId`, `beforeId`, `sinceId`) تُمرَّر كـ **سلاسل نصية رقمية** مطابقة لـ `/^\d{1,19}$/` وتُقارَن في الواجهة باستخدام `BigInt` (`compareNumericId`) — **يُمنع تحويلها بـ `Number()`**.
3. **طهارة `GET` (قاعدة إلزامية — حل C-03):** لا يجوز لأي طلب `GET` تعديل `last_read_message_id` أو `unread_count` أو إصدار `dm.read`. تعليم القراءة يتم حصريًا عبر `POST .../read`.
4. **استراتيجية التوافق المزدوج (Canonical + Peer-Scoped Bridge):**
   - المسارات المعيارية الجديدة تحت `/api/v1/conversations/*` تدعم 1:1 والمحادثات الجماعية مستقبلًا (P2).
   - المسارات المرتبطة بالطرف المقابل `/api/v1/messages/*` تبقى مدعومة كواجهة مريحة لـ 1:1 ومتوافقة مع الواجهة الأمامية الحالية ومفاتيح الكاش (`queryKeys.messages.*`) دون كسر عناوين القائمة الحالية.

---

## 2. عقود نقاط النهاية REST API

### 2.1 قائمة المحادثات وصندوق الطلبات (Conversations & Requests)

| الطريقة والمسار | الوظيفة | الاستعلامات (`Query Params`) |
| :--- | :--- | :--- |
| **`GET /api/v1/conversations`** *(والتوافق `GET /api/v1/messages/conversations`)* | جلب قائمة المحادثات مرتّبة بأحدث نشاط مع عدّاد غير المقروء الدقيق الشامل | `folder`: `'inbox' \| 'requests'` (الافتراضي `'inbox'`)<br>`unreadOnly`: `'true' \| 'false'` (اختياري)<br>`q`: نص بحث بالاسم أو اسم المستخدم (حتى 80 حرفًا، يُطبَّع عربيًا عبر `normalizeArabic`)<br>`cursor`: مؤشر مشفّر base64url لـ `{ lastActivityAt, conversationId }`<br>`limit`: `1..50` (الافتراضي `25`) |

**الاستجابة (`200 OK`):**
```json
{
  "ok": true,
  "data": [
    {
      "conversationId": "104",
      "conversationType": "direct",
      "peer": {
        "id": "42",
        "username": "sara_ye",
        "fullName": "سارة الزرحاني",
        "avatarMediaId": "901"
      },
      "viewerRequestStatus": "accepted",
      "peerRequestState": "accepted",
      "canSend": true,
      "sendBlockedReason": null,
      "pendingMessagesCount": 0,
      "pendingMessagesLimit": 3,
      "lastMessage": "مرحبًا، هل وصلت الملفات؟",
      "lastMessageId": "8891",
      "lastMessageAt": "2026-11-23T00:15:00.000Z",
      "lastMessageBySelf": false,
      "unreadCount": 2,
      "lastReadMessageIdByPeer": "8885"
    }
  ],
  "meta": {
    "requestId": "req_a1b2c3d4",
    "cursor": "eyJsYXN0QWN0aXZpdHlBdCI6IjIwMjYtMTEtMjNUMDA6MTU6MDAuMDAwWiIsImNvbnZlcnNhdGlvbklkIjoiMTA0In0",
    "hasMore": true,
    "unreadCount": 7,
    "pendingRequestsCount": 2
  }
}
```
- **دلالات حالة الطلب غير الملتبسة (حل تعارض Participant vs. Peer):**
  - `viewerRequestStatus: 'accepted' | 'pending_request' | 'declined'` — حالة صف **المستخدم المشاهد نفسه** في `conversation_participants` (تكون `'pending_request'` للمستلم فقط).
  - `peerRequestState: 'accepted' | 'pending'` — حالة صف **الطرف المقابل مُنقّاة للخصوصية**: تكون `'accepted'` إن قَبِل الطرف المقابل، وتكون `'pending'` إذا كان صف الطرف المقابل `'pending_request'` **أو `'declined'`** (لا يُكشَف `'declined'` أبدًا في استجابات `GET` أو أحداث WebSocket حمايةً لخصوصية المستلم).
  - `canSend: boolean` و`sendBlockedReason: 'MESSAGING_FRIENDS_ONLY' | 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED' | 'MESSAGE_REQUEST_PENDING_LIMIT' | 'ACCOUNT_RESTRICTED' | 'CONVERSATION_READ_ONLY' | null` — يُحسبان من الخادم مسبقًا لتمكين الواجهة من تعطيل/إخفاء مربع الكتابة قبل الكتابة (فعندما يكون `viewerRequestStatus === 'pending_request'` يُعيد الخادم `canSend: false` و`sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'` لأن القبول صريح فقط دون قبول تلقائي بالرد)، مع الحفاظ التام على خصوصية الرفض: عند `peer.request_status === 'declined'` يُبقي `GET` القيمة `peerRequestState: 'pending'` ولا يُعيد `'MESSAGE_REQUEST_DECLINED'` سلبًا (لا يظهر `403 MESSAGE_REQUEST_DECLINED` إلا عند محاولة `POST` فعلية؛ وتطبّق سياسة `friends_only` وفق الخيار «أ» المعتمد في `PD-04`).
  - `lastReadMessageIdByPeer: string | null` — تكون **`null` دائمًا** ما لم يكن `viewerRequestStatus === 'accepted' && peerRequestState === 'accepted'`.
- **ضمانات دقة `meta.unreadCount` (حل C-04):**
  - `meta.unreadCount` = مجموع `unread_count` عبر **جميع** المحادثات ذات `viewerRequestStatus = 'accepted'` وغير المحظورة، **غير مقيد بصفحة الـ 25 أو حد 30 السابق**.
  - `meta.pendingRequestsCount` = عدد المحادثات التي فيها `viewerRequestStatus = 'pending_request'` للمستخدم الحالي وغير المحظورة (لا يُخلط مع عدّاد الوارد المقبول).
  - تحافظ الاستجابة على الحقول القديمة (`peer`, `lastMessage`, `lastMessageAt`, `lastMessageBySelf`, `unreadCount`) وتضيف الحقول الجديدة كإضافات متوافقة عكسيًا.

---

### 2.2 جلب الرسائل والاسترداد (Messages Fetch & Forward/Backward Pagination — حل C-01 وC-03)

| الطريقة والمسار | الوظيفة | المبدأ الإلزامي |
| :--- | :--- | :--- |
| **`GET /api/v1/conversations/:conversationId/messages`** | جلب رسائل محادثة بمعرّف المحادثة | **قرائي 100% — صفر تعديل لـ `read_at`** |
| **`GET /api/v1/messages/:peerUserId`** | جسر 1:1 لجلب رسائل المحادثة مع عضو محدد (يعيد `[]` إن لم تبدأ محادثة بعد وكان العضو مرئيًا) | **قرائي 100% — صفر تعديل لـ `read_at`** |

**معاملات الاستعلام (`Query Params`):**
- `limit`: `1..100` (الافتراضي `40` للتحميل الأولي و`beforeId`، و`100` لـ `sinceId`).
- `beforeId` (اختياري، `/^\d{1,19}$/`): لجلب الرسائل الأقدم (`id < beforeId`).
- `sinceId` (اختياري، `/^\d{1,19}$/`): لاسترداد الرسائل الأحدث فقط (`id > sinceId`).
- **الاستبعاد المتبادل:** تمرير `beforeId` و`sinceId` معًا يُرفض فورًا بـ `400 VALIDATION_ERROR`.

**سلوك الأوضاع الثلاثة (حل نهائي لاقتطاع أقدم 100 رسالة):**
1. **الفتح الأولي (لا `beforeId` ولا `sinceId`):**
   - يستعلم الخادم: `WHERE conversation_id = $1 ORDER BY id DESC LIMIT ($limit + 1)`.
   - يعكس الخادم المصفوفة قبل الإرجاع لتصل مرتّبة تصاعديًا زمنيًا `[الأقدم في الصفحة ... الأحدث على الإطلاق]` جاهزة للعرض مباشرة.
   - `meta.hasMoreOlder = rows.length > limit`، `meta.beforeCursor = oldestItem.id`.
2. **التمرير للأعلى (`?beforeId=500`):**
   - يستعلم الخادم: `WHERE conversation_id = $1 AND id < 500 ORDER BY id DESC LIMIT ($limit + 1)` ويعكس المصفوفة للترتيب التصاعدي.
   - يضمن ثبات الترتيب الداخلي بـ `(id)` الفريد الأحادي الاتجاه مع `created_at` (مناعة تامة ضد الرسائل المتزامنة في نفس المللي ثانية).
3. **الاسترداد بعد الانقطاع (`?sinceId=540`):**
   - يستعلم الخادم: `WHERE conversation_id = $1 AND id > 540 ORDER BY id ASC LIMIT ($limit + 1)`.
   - `meta.hasMoreNewer = rows.length > limit` (إذا كان `true`، يكرر المنسّق الحلقة أو ينفّذ إعادة جلب نظيفة للأحدث عند فجوة ضخمة).

**شكل `DirectMessageDto` (متوافق عكسيًا وموسّع):**
```json
{
  "id": "8891",
  "conversationId": "104",
  "senderUserId": "42",
  "recipientUserId": "7",
  "bodyText": "السلام عليكم",
  "clientMessageId": "550e8400-e29b-41d4-a716-446655440000",
  "deliveryStatus": "read",
  "readAt": "2026-11-23T00:16:02.000Z",
  "createdAt": "2026-11-23T00:15:00.000Z"
}
```
- **قاعدة احتساب `readAt` و`deliveryStatus` والخصوصية (متطابقة مع الوثيقة 03):**
  1. إذا كان صف المستلم في `conversation_participants` ليس `'accepted'` (`pending_request` أو `declined`)، يُخفي الخادم `readAt` عن المرسل ويُعيد `readAt: null` و`deliveryStatus: 'sent'` دائمًا.
  2. خلاف ذلك، للرسائل المرحّلة القديمة التي تحمل `messages.legacy_read_at IS NOT NULL`: يُعاد `readAt = legacy_read_at` حرفيًا لحفظ الطابع الزمني التاريخي لكل رسالة.
  3. للرسائل الجديدة (أو المرحّلة التي قُرئت بعد الترحيل): إذا كان `m.id <= recipient_participant.last_read_message_id` يُعاد `readAt = recipient_participant.last_read_at` و`deliveryStatus = 'read'`، وإلا `readAt = null` و`deliveryStatus = 'sent'`.
- **حقول `meta` الكاملة لاستجابة `GET` (متطابقة حرفيًا مع `threadMeta` في الوثيقة 02):**
  `{ requestId, conversationId, viewerRequestStatus, peerRequestState, canSend, sendBlockedReason, peerCanReceiveTyping, pendingMessagesCount, pendingMessagesLimit, hasMoreOlder, beforeCursor, hasMoreNewer, lastReadMessageIdByPeer }`.

---

### 2.3 إرسال رسالة (Send Message + Idempotency Before Rate Limiting — حل C-05 وC-06)

| الطريقة والمسار | الترويسات الاختيارية | جسم الطلب (`Zod .strict()`) |
| :--- | :--- | :--- |
| **`POST /api/v1/messages/:peerUserId`** | `Idempotency-Key: <uuid 8..64>` | `{ "bodyText": string (trim, 1..2000), "clientMessageId"?: string (8..64) }` |
| **`POST /api/v1/conversations/:conversationId/messages`** | `Idempotency-Key: <uuid 8..64>` | `{ "bodyText": string (trim, 1..2000), "clientMessageId"?: string (8..64) }` |

- **التسلسل الحتمي الآمن ضد سباق أول رسالة ومنع استهلاك الحصة المكرر (`R-12` + `R-13`):**
  - يُؤخذ مفتاح التكرار من `body.clientMessageId ?? req.header('idempotency-key')` (يُشترط طول 8–64 حرفًا `[a-zA-Z0-9_-]`).
  - يُنفَّذ التسلسل الدقيق التالي لضمان **رسالة واحدة، إشعار واحد، حدث واحد، واستهلاك حصة Rate Limit واحدة فقط** حتى تحت طلبات أول رسالة متزامنة لمحادثة غير موجودة بعد:
    1. **فحص Idempotency مبدئي سريع (Pre-Lock Fast Path):** إن وُجدت محادثة قائمة ومفتاح `clientMessageId` مطابق لنفس `(conversation_id, sender_user_id, client_message_id)` ← إرجاع الرسالة الأصلية فورًا بـ `200 OK` (بصفر أقفال وبصفر استهلاك حصة).
    2. **إنشاء وقفل المحادثة والمشاركين داخل `tx`:** `INSERT INTO conversations ... ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` *(شرط الفهرس الجزئي إلزامي في PostgreSQL 16 وPGlite)* ← `SELECT ... WHERE direct_pair_key = $1 AND conversation_type = 'direct' FOR UPDATE` على المحادثة ← `INSERT INTO conversation_participants ... ON CONFLICT (conversation_id, user_id) DO NOTHING` ← `SELECT ... ORDER BY user_id ASC FOR UPDATE` (تسلسل تام بلا Deadlock).
    3. **فحص Idempotency الثاني تحت قفل `FOR UPDATE` (قبل السياسات وقبل Rate Limiting):** إعادة فحص `(conversation_id, sender_user_id, client_message_id)`. عند التطابق مع رسالة أدرجها طلب متزامن فائز ← إرجاع الرسالة الأصلية فورًا بحالة **`200 OK`** بصفر استهلاك حصة، صفر إشعار، وصفر حدث.
    4. **التحقق الصارم من القبول الصريح وحدود الطلب (`R-12`):** إذا كان صف المُرسِل نفسه `viewerRequestStatus === 'pending_request'` ← **`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`** (**لا يوجد قبول تلقائي بالرد** حتى عبر استدعاء API مباشر). وإذا كان صف أي من الطرفين `'declined'` (وليسا صديقين) ← `403 MESSAGE_REQUEST_DECLINED`. وإذا كان صف المستلم `'pending_request'` وعدد رسائل المرسل ≥ 3 ← `403 MESSAGE_REQUEST_PENDING_LIMIT`.
    5. **فتح `SAVEPOINT sp_msg_quota_insert` + استهلاك الحصة ذريًا + `INSERT INTO messages`:** استهلاك حصص `messaging_rate_limits` بالترتيب الثابت (`msg:burst` ← `msg:hourly` ← `msg:req_daily` عند `isNewPendingRequest`) ثم إدراج الرسالة.
    6. **سقوط آمن لقيد التفرد (`23505` على `uq_messages_idempotency`):** عند أي استثناء `23505` دفاعي ← `ROLLBACK TO SAVEPOINT sp_msg_quota_insert` (يعكس استهلاك الحصة أيضًا!) ← `SELECT` للرسالة الأصلية الملتزَم بها ← إرجاع **`200 OK`** بصفر إشعار أو حدث مكرر.
- **الاستجابة الناجحة:** `201 Created` (للإدراج الجديد) أو `200 OK` (لإعادة الإرسال المتطابقة Idempotent) مع `DirectMessageDto` + `meta: { requestId, conversationId, viewerRequestStatus, peerRequestState, canSend, sendBlockedReason, pendingMessagesCount, pendingMessagesLimit }`.

---

### 2.4 تعليم الرسائل كمقروءة صراحةً (Explicit Incoming-Only Read Receipt — حل C-03)

| الطريقة والمسار | جسم الطلب (`Zod .strict()`) | الاستجابة (`200 OK`) |
| :--- | :--- | :--- |
| **`POST /api/v1/messages/:peerUserId/read`** | `{ "lastReadMessageId"?: string }` | `{ ok: true, data: { conversationId, peerUserId, lastReadMessageId, readAt, markedCount, unreadCount } }` |
| **`POST /api/v1/conversations/:conversationId/read`** | `{ "lastReadMessageId": string }` | نفس المخرجات |

**الضوابط الأمنية والذرية الإلزامية:**
1. **التحقق الصارم للرسائل الواردة فقط (`Incoming-Message-Only Watermark`):**
   - يجب أن ينتمي `lastReadMessageId` إلى صف حقيقي في `messages` يحقق الشرط المركّب: **`conversation_id = $convId AND sender_user_id <> $readerUserId`** (رسالة **واردة** من الطرف المقابل حصرًا — **يُرفض تمرير معرّف رسالة أرسلها القارئ نفسه أو معرّف خارج المحادثة بـ `400 INVALID_READ_WATERMARK`**!).
   - عند غياب `lastReadMessageId` في جسر `/messages/:peerUserId/read`: يختار الخادم تلقائيًا `MAX(id)` من `messages WHERE conversation_id = $convId AND sender_user_id <> $readerUserId`. وإن لم توجد محادثة قائمة بعد مع `:peerUserId` يعيد `200 OK` بـ `{ conversationId: null, peerUserId, lastReadMessageId: "0", readAt: null, markedCount: 0, unreadCount: 0 }`، وإن وُجدت المحادثة بلا رسائل واردة بعد يعيد `200 OK` بـ `{ conversationId, peerUserId, lastReadMessageId: "0", readAt: null, markedCount: 0, unreadCount: 0 }` دون أي كتابة أو بث.
2. **أحادي الاتجاه ومقفل ضد السباق وتكراري آمن (`FOR UPDATE` + Monotonic & Idempotent):**
   - تُقفل صف القارئ في `conversation_participants` بـ `SELECT ... FOR UPDATE` داخل المعاملة `tx`.
   - إذا كان `targetId <= prev_last_read_message_id`: يُعاد `markedCount: 0` فورًا دون تحديث DB ودون بث `dm.read`.
   - وإلا يُحسَب `markedCount = COUNT(*) FROM messages WHERE conversation_id = $convId AND sender_user_id <> $readerUserId AND id > prev_last_read_message_id AND id <= targetId`، ثم يُحدّث `last_read_message_id = targetId`, `last_read_at = NOW()`, و`unread_count = COUNT(*) FROM messages WHERE conversation_id = $convId AND sender_user_id <> $readerUserId AND id > targetId`.
3. **شرط `message_requests` القطعي (بلا غموض):** إذا كانت حالة القارئ `viewerRequestStatus !== 'accepted'` (`'pending_request'` أو `'declined'`)، يُرفض `POST .../read` صراحةً بـ **`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`** بصفر تعديل في DB وصفر بث لـ `dm.read` (حمايةً لـ `BR-MSG-02`).
4. **المحادثات التاريخية التي تحولت لقراءة فقط بعد `friends_only`:** يظل `POST .../read` **مسموحًا** للقارئ في المحادثة المقبولة سابقًا لتصفير شارة `unread_count` لديه، ويبث `dm.read` فقط لعدم وجود حظر ثنائي.
5. **ترتيب البث:** `dm.read` يُسجَّل عبر `publishAfterCommit(tx, ...)` فلا يصدر أبدًا إلا بعد نجاح `COMMIT` وفقط إذا `markedCount > 0` و`viewerRequestStatus === 'accepted'`.

---

### 2.5 دورة حياة طلبات المراسلة (`Message Requests` — حل C-02)

#### مصفوفة سياسة `who_can_message` (تُطبَّق حصريًا في الخادم داخل `MessagingPolicyService`)

| سياسة المستلم (`who_can_message`) | العلاقة: صديق (`isFriend`) | العلاقة: غير صديق (محادثة مقبولة سابقًا) | العلاقة: غير صديق (لا توجد محادثة مقبولة) |
| :--- | :--- | :--- | :--- |
| **`everyone`** | صندوق الوارد (`accepted`) | صندوق الوارد (`accepted`) | صندوق الوارد (`accepted`) |
| **`friends_only`** | صندوق الوارد (`accepted`) | **مرفوض** (`403 MESSAGING_FRIENDS_ONLY`)* | **مرفوض** (`403 MESSAGING_FRIENDS_ONLY`) |
| **`message_requests`** *(الافتراضي)* | صندوق الوارد (`accepted`) | صندوق الوارد (`accepted`) | **صندوق الطلبات (`pending_request`)** |

*\*سلوك المحادثات التاريخية مع `friends_only` (قرار مالك المنتج المعتمد `PD-04 — APPROVED ✓`):*
- **السياسة المعتمدة (الخيار أ — تطبيق صارم للسياسة الأحدث):** تُقيَّم `who_can_message` على إعدادات **المستلم (`target`)** بصورة غير متماثلة؛ فإذا غيّر «أ» سياسته إلى `friends_only` أو ألغى صداقته مع «ب»:
  - تبقى المحادثة التاريخية مرئية لـ «ب» في صندوق الوارد في وضع **قراءة فقط** (`canSend: false`, `sendBlockedReason: 'MESSAGING_FRIENDS_ONLY'`, `peerCanReceiveTyping: false`).
  - يُرفض أي `POST` جديد من «ب» بـ `403 MESSAGING_FRIENDS_ONLY` وتُحجب إشارات `dm:typing` من «ب» إلى «أ».
  - يظل `POST .../read` متاحًا لـ «ب» لتصفير أي رسائل سابقة غير مقروءة، بينما يُحكَم إرسال «أ» إلى «ب» بسياسة «ب» الخاصة (`everyone` / `message_requests` / `friends_only`).
- *(ملاحظة معمارية محفوظة: يظل البديل «ب» — استثناء المحادثات المقبولة سابقًا — محصورًا في دالة وحيدة داخل `MessagingPolicyService.canSendToExistingConversation()` إن تغيّر قرار المنتج مستقبلًا، دون أي تغيير في المخطط أو العقود الأخرى).*

#### مخطط حالات طلب المراسلة (State Machine — القبول الصريح فقط `R-12`)

> **قاعدة القبول الصريح الحصرية (`Explicit Acceptance Only`):** لا يوجد أي قبول تلقائي بالرد على طلب مراسلة معلّق. تبقى نافذة الكتابة مخفية لدى المستلم (`canSend: false, sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'`)، وأي محاولة مباشرة لاستدعاء `POST /messages` أو `POST .../read` من المستلم قبل القبول الصريح تُرفض من الخادم بحالة **`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`** دون تغيير الحالة أو إدراج أي رسالة.

```mermaid
stateDiagram-v2
    [*] --> accepted: "صديق OR سياسة المستلم everyone"
    [*] --> pending_request: "غير صديق AND سياسة المستلم message_requests"
    pending_request --> pending_request: "المرسل يرسل حتى 3 رسائل (المستلم محظور من POST /messages وPOST /read بـ 409)"
    pending_request --> accepted: "المستلم ينقر قبول صراحةً (POST /accept) OR يصبحان صديقين"
    pending_request --> declined: "المستلم ينقر رفض (POST /reject)"
    pending_request --> blocked: "المستلم يحظر المرسل (POST /blocks/:id) -> cache_purge"
    declined --> accepted: "إذا أصبحا صديقين لاحقًا فقط"
    declined --> declined: "أي إرسال جديد يُرفض (403 MESSAGE_REQUEST_DECLINED)"
```

#### نقاط نهاية طلبات المراسلة
- `GET /api/v1/conversations?folder=requests` (والتوافق `GET /api/v1/messages/requests`): سرد الطلبات المعلّقة (`request_status = 'pending_request'`).
- `POST /api/v1/conversations/:conversationId/accept` (و`POST /api/v1/messages/requests/:peerUserId/accept`):
  - يقبل جسم طلب اختياري `{ "markAsRead"?: boolean }` (الافتراضي `true`): ينقل صف المستلم من `pending_request` إلى `accepted` داخل معاملة ACID، ويضبط `request_responded_at = NOW()`، وإذا كان `markAsRead !== false` يحدّث `last_read_message_id` إلى `conversations.last_message_id` ويصفّر `unread_count = 0` ذريًا، ثم يبث `message_request.accepted` (و`dm.read` إن تصفّرت رسائل) للطرفين بعد `COMMIT`.
- **الترقية التلقائية عند الصداقة دون اقتران دوري (`Zero Coupling`):** إذا أصبحت العلاقة صداقة لاحقًا (`relationship.isFriend === true`)، تقوم `MessagingPolicyService` تلقائيًا بترقية أي محادثة قائمة بحالة `pending_request` أو `declined` إلى `accepted` عند أول إرسال أو فتح، دون الحاجة لحقن `MessagingModule` داخل `SocialGraphService`.
- `POST /api/v1/conversations/:conversationId/reject` (و`POST /api/v1/messages/requests/:peerUserId/reject`):
  - ينقل صف المستلم إلى `declined`، يصفر `unread_count = 0` للمستلم، ويبث `message_request.rejected` للمستلم فقط (خيار الخصوصية لمنع استفزاز المرسل، مع رفض إرسال المرسل اللاحق بـ `403 MESSAGE_REQUEST_DECLINED`).
- **الحظر من داخل الطلب:** يستدعي المسار الموحّد القائم `POST /api/v1/blocks/:senderId` (بدون تكرار منطق الحظر!) والذي يُطلق تلقائيًا إخلاء `bilateral_block` + `messaging.cache_purge`.
- **منع الإغراق بالطلبات والإشعارات المكررة:**
  - حد يومي لطلبات المراسلة الجديدة: **10 مستلمين جدد / 24 ساعة** لكل مرسل (`429 MESSAGE_REQUEST_DAILY_LIMIT`).
  - حد الرسائل قبل القبول: **3 رسائل كحد أقصى** داخل طلب معلّق قبل قبول المستلم (`403 MESSAGE_REQUEST_PENDING_LIMIT` — معتمد في `PD-02 ✓`).
  - **الإشعارات:** يُصدر إشعار `DIRECT_MESSAGE_RECEIVED` (`isRequest: true`) **مرة واحدة فقط عند الرسالة الأولى** (`isNewPendingRequest === true`)؛ ولا يصدر أي إشعار جديد للرسالتين #2 و#3 قبل القبول.

---

## 3. حدود المعدل الموزّعة (Distributed Rate Limiting) وكتالوج الأخطاء الموحّد

### 3.1 سياسة Rate Limiting الموزّعة على الجدول المخصّص `messaging_rate_limits` (`R-15` — بلا Redis وبلا تداخل مع `auth_rate_limits`)
بعد تدقيق جدول `auth_rate_limits` القائم (`001_r1_identity_rbac_audit.sql` — انظر الوثيقة 03 §3.6)، تقرّر عزله كليًا عن حدود المراسلات وإضافة جدول خفيف مخصّص **`messaging_rate_limits`** داخل الترحيل `008`. وتُضاف إلى [`RateLimitService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts) دالتان معزولتان (`assertAndConsumeMessagingQuota(exec, ...)` و`purgeExpiredMessagingBuckets(limit)`) دون أي تعديل على `auth_rate_limits` أو دوال المصادقة القائمة (`assertNotLocked`, `recordFailure`, `clearBuckets`, `assertAndConsumeHourlyQuota`):
- **العزل والتحديث الذري وإعادة ضبط النافذة:** عبارة `INSERT INTO messaging_rate_limits ... ON CONFLICT (bucket_key) DO UPDATE ... WHERE window_expires_at <= NOW() OR request_count < $maxCount RETURNING ...` تُنفَّذ داخل `tx` وتحت `SAVEPOINT sp_msg_quota_insert` **بعد فحصَي `Idempotency-Key` وقبل `INSERT INTO messages`** بترتيب حتمي ثابت (`msg:burst` ← `msg:hourly` ← `msg:req_daily`). عند انتهاء `window_expires_at <= NOW()` يُعاد ضبط العدّاد ذريًا إلى `1` وتُحسب نافذة جديدة `NOW() + make_interval(secs => $windowSeconds)`.
- **حساب `Retry-After`:** عند إرجاع 0 صفوف (السقف ممتلئ دون كتابة WAL)، يُحسب `retryAfterSeconds = GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_expires_at - NOW()))))` ويُعاد في ترويسة `Retry-After` وحقل `error.retryAfterSeconds`.
- **تنظيف الصفوف المنتهية:** مسح دوري بدفعات محكومة (`LIMIT 1000`) عبر فهرس `idx_messaging_rate_limits_expires` (`WHERE window_expires_at < NOW() - INTERVAL '1 hour'`) دون المساس بـ `auth_rate_limits`.

| النطاق (`bucketKey`) | الحد | النافذة الثابتة الذرية | رمز الخطأ (`HTTP 429`) | ملاحظات العزل والتوزيع |
| :--- | :---: | :---: | :--- | :--- |
| `msg:burst:{userId}` | 20 رسالة | 60 ثانية | `MESSAGING_RATE_LIMITED` (مع `Retry-After`) | معزول في `messaging_rate_limits` ومشترك عبر جميع النسخ (`pg_notify`/PGlite) |
| `msg:hourly:{userId}` | 300 رسالة | 3600 ثانية | `MESSAGING_HOURLY_LIMIT_EXCEEDED` (مع `Retry-After`) | معزول في `messaging_rate_limits` ومشترك عبر جميع النسخ |
| `msg:req_daily:{userId}` | 10 طلبات مراسلة جديدة | 86400 ثانية | `MESSAGE_REQUEST_DAILY_LIMIT` (مع `Retry-After`) | يُستهلك فقط عند `isNewPendingRequest === true` |
| `dm_typing:{socketId}:{peerId}` | إشارة واحدة | `400ms` (قائم في `RealtimeGateway`) | إسقاط صامت `{ delivered: false }` | محلي لعقدة Socket.IO لأن كل `socketId` مرتبط بعقدة واحدة |

### 3.2 كتالوج الأخطاء الموحّد (`AppError`)
| رمز الخطأ | HTTP | الرسالة العربية (`messageAr`) | السبب |
| :--- | :---: | :--- | :--- |
| `SELF_MESSAGE_FORBIDDEN` | `409` | لا يمكنك مراسلة نفسك. | محاولة إرسال/فتح محادثة مع نفس `userId` |
| `USER_NOT_FOUND` | `404` | المستخدم غير موجود. | مستخدم غير موجود أو محظور ثنائيًا أو معطل/موقوف (غير مميّز) |
| `CONVERSATION_NOT_FOUND` | `404` | المحادثة غير موجودة. | معرّف محادثة غير موجود أو المستخدم ليس مشاركًا فيها (Fail-Closed) |
| `MESSAGING_FRIENDS_ONLY` | `403` | هذا المستخدم يستقبل الرسائل من الأصدقاء فقط. | سياسة المستلم `friends_only` والمرسل ليس صديقًا |
| `MESSAGE_REQUEST_DECLINED` | `403` | تعذّر إرسال الرسالة لأن طلب المراسلة مرفوض. | محاولة إرسال بعد رفض الطلب (من أي طرف ما لم يصبحا صديقين) |
| `MESSAGE_REQUEST_PENDING_LIMIT` | `403` | وصلت إلى الحد الأقصى للرسائل قبل قبول طلب المراسلة. | تجاوز 3 رسائل في طلب لم يُقبل بعد |
| `MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` | `409` | يجب قبول طلب المراسلة أولًا قبل الرد أو تعليم الرسائل كمقروءة. | استدعاء `POST /messages` أو `POST .../read` من المستلم على طلب مراسلة لم يُقبل بعد (`viewerRequestStatus === 'pending_request'`، أو `POST .../read` على `'declined'`) |
| `MESSAGE_REQUEST_ALREADY_ACCEPTED` | `409` | لا يمكن رفض محادثة مقبولة بالفعل. | محاولة استدعاء `POST .../reject` على محادثة بحالة `'accepted'` (`REV-04a`) |
| `CONVERSATION_READ_ONLY` | `403` | هذه المحادثة للقراءة فقط لأن الحساب الآخر محذوف. | محاولة إرسال رسالة جديدة في محادثة تاريخية مقبولة مع حساب بحالة `deleted_anonymized` (`PD-01` الخيار أ / `REV-02`) |
| `ACCOUNT_RESTRICTED` | `403` | الحساب مقيد مؤقتًا عن تنفيذ عمليات الكتابة. | حساب بحالة `restricted` يحاول الإرسال |
| `INVALID_READ_WATERMARK` | `400` | معرّف الرسالة المقروءة غير صالح لهذه المحادثة. | `lastReadMessageId` خارج المحادثة أو يعود لرسالة أرسلها القارئ نفسه |
| `MESSAGING_RATE_LIMITED` | `429` | تم تجاوز معدل إرسال الرسائل المسموح به. يرجى المحاولة لاحقًا. | تجاوز حد الاندفاع (20 رسالة / 60 ثانية) |
| `MESSAGING_HOURLY_LIMIT_EXCEEDED` | `429` | تم بلوغ الحد الساعي لإرسال الرسائل. يرجى الانتظار. | تجاوز الحد الساعي (300 رسالة / ساعة) |
| `MESSAGE_REQUEST_DAILY_LIMIT` | `429` | تم بلوغ الحد اليومي لطلبات المراسلة الجديدة. | تجاوز 10 طلبات مراسلة جديدة خلال 24 ساعة |

---

## 4. عقود أحداث البث الفوري (`Socket.IO /realtime`)

تُبث جميع الأحداث عبر الغلاف القياسي الموجود في [`packages/shared/src/realtime.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/realtime.ts):  
`event: 'realtime:event'` → `{ eventId: 'evt_<uuid>', type, version: 1, occurredAt: ISO, entityId, actorId, payload }`.  
**سقف الحمولة:** كل حدث مضمون < `7,500` بايت UTF-8 للتوافق مع `PgListenNotifyAdapter` (في حال تجاوز نص عربي طويل الحد عند التوسع المستقبلي، يُضغط بـ `{ __compacted: true, conversationId, messageId }` ليعيد العميل جلبه بـ `sinceId`).

### 4.1 جدول العقود الكامل للأحداث الثمانية (10 خصائص إلزامية لكل حدث)

| الحدث (`type`) | 1. المصدر | 2. المستقبل (الغرف) | 3. صلاحيات الوصول | 4. الحمولة (`payload`) | 5-6. `eventId` / `version` | 7. الترتيب | 8. Deduplication | 9. سلوك Reconnect | 10. سلوك Failure |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`dm.created`** | `MessagesService.send` (بعد `COMMIT`) | المحادثة المقبولة: `user:{senderId}` و`user:{recipientId}`. طلب معلّق: **`user:{senderId}` فقط** (لإزالة التكرار عبر تبويبات المرسل؛ المستلم يستقبل `message_request.*`) | مشارك مصادق عليه، لا حظر ثنائي، جلسة نشطة | `{ id, conversationId, senderUserId, recipientUserId, bodyText, clientMessageId, deliveryStatus, readAt: null, createdAt, viewerRequestStatus, peerRequestState, pendingMessagesCount, pendingMessagesLimit }` | `evt_<uuid>` / `v1` | تصاعدي بـ `BigInt(id)` | `SeenEventIdDeduplicator` + مطابقة `msg.id` و`clientMessageId` | استرداد عبر `GET ?sinceId=` للمحادثة النشطة + إبطال `conversations` | معزول في `afterCommit`؛ الرسالة محفوظة في DB وتستعاد بالـ Recovery |
| **`dm.read`** | `ConversationsService.markRead` و`MessageRequestsService.accept(markAsRead:true)` (بعد `COMMIT`) | `user:{readerId}` و`user:{peerId}` | المحادثة `accepted` فقط + `markedCount > 0` + لا حظر | `{ conversationId, peerUserId, readerUserId, lastReadMessageId, readAt, markedCount }` | `evt_<uuid>` / `v1` | أحادي الاتجاه (`BigInt(lastReadMessageId) >= prev`) | `eventId` + تجاهل أي `lastReadMessageId` أقدم | تحديث `lastReadMessageIdByPeer` عند إعادة جلب المحادثة النشطة | معزول؛ تتزامن حالة القراءة في الفتح/الاسترداد التالي |
| **`dm.typing`** | `RealtimeGateway.handleDmTyping` (إدخال `dm:typing`) | `user:{targetId}` فقط | حساب المرسل `active` (غير `restricted`) + لا حظر + `canSend === true` + المحادثة `accepted` للطرفين (أو علاقة تسمح بـ `everyone`/صداقة؛ **ممنوع في `pending_request` و`declined` و`friends_only` لغير الصديق**) | `{ conversationId?, senderUserId, recipientUserId, isTyping }` | `evt_<uuid>` / `v1` | فوري عابر (TTL `3500ms`) | Throttle خادم `400ms` وعميل `450ms` | يُمسح فورًا عند Disconnect/Reconnect (لا يُسترد) | إسقاط صامت `{ delivered: false }` بلا تأثير |
| **`message_request.created`** | `MessagesService.send` (**الرسالة #1 فقط** عند `isNewPendingRequest === true`) | `user:{recipientId}` فقط (المرسل يستقبل `dm.created`) | المستلم غير محظور، سياسته `message_requests` | `{ conversationId, sender: PeerMini, messageId, createdAt, pendingRequestsCount }` *(بلا مقتطف نص طويل؛ يصاحبه إشعار واحد فقط)* | `evt_<uuid>` / `v1` | حدث إنشاء وحيد للمحادثة | `eventId` + `conversationId` | إبطال `queryKeys.messages.requests()` و`conversations()` (لتحديث `pendingRequestsCount`) | يُسترد تلقائيًا عند فتح الطلبات أو إعادة الاتصال |
| **`message_request.updated`** | `MessagesService.send` (**الرسائل اللاحقة #2–#3** عند `isFollowUpInPendingRequest === true`) | `user:{recipientId}` فقط (المرسل يستقبل `dm.created`) | المستلم غير محظور، صفه ما زال `pending_request` | `{ conversationId, senderUserId, messageId, createdAt, pendingRequestsCount }` *(بلا إشعار Push/In-App مكرر!)* | `evt_<uuid>` / `v1` | تصاعدي بـ `BigInt(messageId)` | `eventId` + `messageId` | إبطال `requests()` + استرداد `?sinceId=` إن كانت نافذة الطلب مفتوحة حاليًا | يُسترد عند الفتح التالي للطلب |
| **`message_request.accepted`** | `MessageRequestsService.accept` (بعد `COMMIT`) | `user:{senderId}` و`user:{recipientId}` | مشاركا الطلب فقط | `{ conversationId, acceptedByUserId, peerUserId, acceptedAt }` | `evt_<uuid>` / `v1` | حالة انتقال واحدة | `eventId` | إبطال `conversations()` + `requests()` + تحديث `threadMeta` (`viewerRequestStatus/peerRequestState = 'accepted'`) | يتزامن عند إعادة الجلب |
| **`message_request.rejected`** | `MessageRequestsService.reject` (بعد `COMMIT`) | `user:{recipientId}` (أجهزة المستلم الأخرى فقط لحماية الخصوصية) | المستلم صاحب القرار فقط | `{ conversationId, rejectedByUserId, peerUserId, rejectedAt }` | `evt_<uuid>` / `v1` | حالة انتقال واحدة | `eventId` | إبطال `requests()` على تبويبات المستلم | يتزامن عند إعادة الجلب |
| **`messaging.cache_purge`** *(موحّد مع `cache.purge` بنطاق `'messaging'`)* | `RealtimeGateway.handleRoomEviction('bilateral_block')` عند `SocialGraphService.block` | `user:{userAId}` و`user:{userBId}` | تلقائي إجباري من الخادم عند الحظر الثنائي أو إخفاء الحساب | `{ scope: 'messaging', peerUserId, conversationId?, reason: 'BLOCKED' \| 'ACCOUNT_HIDDEN' }` | `evt_<uuid>` / `v1` | فوري أعلى أولوية | `eventId` | أي محاولة استرداد لاحقة تعيد `404` فتطهّر الكاش مجددًا | آلية مزدوجة: حدث لحظي + تطهير `403/404` في Recovery |

---

## 5. بروتوكول الاسترداد الآمن وبروتوكول الحظر الفوري

### 5.1 إصلاح `RealtimeRecoveryCoordinator` (إنهاء C-03 نهائيًا)
1. **تتبع المحادثة النشطة فقط:** يحتفظ المنسّق بحقل `activeThreadPeerId: string | null` يُضبط فقط حين يكون مكوّن `ConversationThread` ظاهرًا في شاشة المستخدم (`document.visibilityState === 'visible'` والتبويب `messages`).
2. **عند `reconnect` أو `visibilitychange` أو `online`:**
   - **لا يحلّق أبدًا** على جميع مفاتيح `['messages', 'thread']` المخزنة بالذاكرة!
   - يجلب `GET /api/v1/messages/${activeThreadPeerId}?sinceId=${maxMsgId}` **للمحادثة المفتوحة حاليًا فقط** (وهو طلب قرائي صرف 100%).
   - إذا أضافت الاستجابة رسائل جديدة والمستخدم يشاهد أسفل المحادثة فعلًا، يُطلق `useActiveConversation` طلبًا صريحًا `POST /api/v1/messages/${activeThreadPeerId}/read`.
   - يُبطل `queryKeys.messages.conversations()` و`queryKeys.messages.requests()` لتحديث العدادات وقائمة الصندوق.

### 5.2 بروتوكول إخلاء الحظر الفوري (حل C-07)
1. عند استدعاء `SocialGraphService.block(A, B)`: يصدر داخل المعاملة `eventBus.evictRoomsAfterCommit(tx, { kind: 'bilateral_block', userAId: A, userBId: B })`.
2. في `RealtimeGateway.handleRoomEviction('bilateral_block')`: بالإضافة لإطفاء الحضور وإخلاء غرف المنشورات، يبث `messaging.cache_purge` لـ `user:{A}` (بـ `peerUserId: B`) ولـ `user:{B}` (بـ `peerUserId: A`).
3. في العميل (`applyRealtimeEventToQueryClient`):
   - يحذف فورًا `queryKeys.messages.thread(peerUserId)` من TanStack Query (`removeQueries`).
   - يزيل المحادثة فورًا من كاش `conversations()` و`requests()` ويعيد احتساب العدادات (`invalidateQueries`).
   - يطلق Callback لإغلاق نافذة المحادثة النشطة فورًا إن كانت مفتوحة مع `peerUserId` وعرض حالة «هذا المستخدم غير متاح للمراسلة».

---

## 6. خطة التوافق مع الاختبارات الحالية (`r4b`, `p2`, `p4`)

كشف التدقيق وتقاطعه مع المعمارية الجديدة أن 3 اختبارات قائمة تختبر السلوك القديم المعيب (C-02 وC-03):
1. [`r4b.social-hub.spec.ts:150-198`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts#L150-L198): `host` و`guest` غير صديقين (سياستهما الافتراضية `message_requests`) ويفترض الاختبار أن `GET /messages/:hostId` يصفّر غير المقروء.
2. [`p2.realtime-gateway.spec.ts:386-436`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p2.realtime-gateway.spec.ts#L386-L436): `alice` و`bob` غير صديقين ويفترض الاختبار صدور `dm.read` و`dm.typing` مباشرة من `GET`.
3. [`p4.recovery-scalability.spec.ts:358-395`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p4.recovery-scalability.spec.ts#L358-L395): يفترض أن `GET /messages/:aliceId?sinceId=m1Id` يعيد `readAt !== null`.

**سياسة التحديث المنضبطة (في المرحلة 02 فقط — دون تعطيل أي اختبار):**
- تُحدَّث تهيئة المستخدمين في هذه الاختبارات الثلاثة إما بقبول الصداقة أو قبول طلب المراسلة + استدعاء `POST /api/v1/messages/:peerId/read` الصريح، مع إضافة اختبارات سلبية صريحة تؤكد أن `GET` (مع أو بدون `sinceId`) **لا يغيّر `readAt`**، وأن غير الصديق في `message_requests` **لا يستقبل `dm.read` ولا `dm:typing` قبل القبول**.
