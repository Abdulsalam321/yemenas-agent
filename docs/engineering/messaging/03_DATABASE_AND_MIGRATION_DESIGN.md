# تصميم قاعدة البيانات والفهارس وخطة الترحيل — وحدة المراسلات (YAMNA)

**الوثيقة:** `docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md`  
**المرحلة:** `COMMAND 01 — YAMNA MESSAGING ARCHITECTURE & PRODUCT DESIGN`  
**المرجع الإلزامي:** [`docs/engineering/messaging/01_BASELINE_AUDIT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/01_BASELINE_AUDIT.md) و[`DATABASE_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/DATABASE_DESIGN.md#L195-L200)  
**الوضع:** تصميم فقط — **لم يُنشَأ أي ملف Migration ولم يُنفَّذ أي أمر SQL**.

---

## 1. مقارنة البدائل المعمارية لنموذج البيانات

درس فريق هندسة البيانات والمعمارية 3 خيارات بعمق قبل الحسم:

| معيار المقارنة | الخيار 1: ترقيع `direct_messages` فقط | الخيار 2: الانتقال إلى النموذج المعياري (`conversations` + `participants` + `messages` + `deletions`) مع ترحيل آمن داخل قاعدة البيانات | الخيار 3: تشغيل مزدوج طويل الأمد (Dual-Write لجدولَين) |
| :--- | :---: | :---: | :---: |
| **إصلاح C-01 (Pagination الأحدث + الأقدم)** | ممكن جزئيًا | **ممتاز** (`(conversation_id, id DESC)` فهرس مباشر بسيط) | معقد (دمج صفحتين) |
| **إصلاح C-02 (`message_requests`)** | **هش جدًا** (يحتاج جدولًا جانبيًا منفصلًا لحالة كل زوج ويتكرر التحقق في كل استعلام) | **أصيل ونظيف** (`request_status` لكل مشارك في `conversation_participants`) | معقد ومصدر تضارب |
| **إصلاح C-04 (`listConversations` + `totalUnread`)** | **مكلف** (يتطلب مسح رسائل المستخدم بـ `ROW_NUMBER()` أو جدول تلخيص منفصل عمليًا = إعادة اختراع `conversations`!) | **أمثل** (`O(log N)` عبر `conversation_participants` + `unread_count` ذري) | مزدوج الكلفة |
| **منع الإرسال المكرر (`Idempotency`)** | ممكن بإضافة عمود | **أصيل** (`UNIQUE (conversation_id, sender_user_id, client_message_id)`) | مزدوج |
| **توسّع P2 (حذف لدي/للجميع، ردود، مرفقات، مجموعات، كتم)** | **ينهار** (مربوط ببنية `sender/recipient` الثنائية) | **جاهز بنيويًا دون كسر لاحق** | غير عملي |
| **توافق PGlite وPostgreSQL 16** | عالٍ | **100% متوافق** (SQL قياسي دون إضافات خارجية) | معقد بالاختبارات |
| **مخاطرة الترحيل** | منخفضة | **مضبوطة جدًا** مع ترحيل ذري غير هدّام (إبقاء `direct_messages` كنسخة مرجعية مؤقتة) | عالية (تزامن الكتابة المزدوجة) |

### القرار المعماري المعتمد: **الخيار 2 — الانتقال إلى النموذج المعياري مع ترحيل ذري يحفظ كامل البيانات القديمة**
- **قرار حاسم لتقليل التعقيد:** **لا ننشئ جدولًا خامسًا منفصلًا باسم `message_requests`**، بل نُدير حالة الطلب مباشرة في `conversation_participants.request_status` (`'accepted' | 'pending_request' | 'declined'`) لأن كل طلب مراسلة هو في جوهره محادثة ثنائية في حالة انتظار لدى المستلم؛ وهذا يمنع وجود مصدرَين متعارضَين للحقيقة، ويطابق التصميم المرجعي في [`DATABASE_DESIGN.md:197`](file:///c:/xampp/htdocs/the%20end/DATABASE_DESIGN.md#L197).

---

## 2. المخطط العلائقي المستهدف (Entity-Relationship Model)

```mermaid
erDiagram
    users ||--o{ conversation_participants : participates
    conversations ||--|{ conversation_participants : has
    conversations ||--o{ messages : contains
    users ||--o{ messages : sends
    messages ||--o{ message_deletions : hidden_for
    users ||--o{ message_deletions : hides
    media_assets ||--o{ messages : attached_to_p2
    messages ||--o{ messages : replies_to_p2

    conversations {
        BIGINT id PK
        VARCHAR conversation_type "direct | group"
        VARCHAR direct_pair_key "UNIQUE partial for direct (min:max)"
        VARCHAR title "NULL for direct"
        BIGINT created_by FK
        BIGINT last_message_id "Logical ref to messages.id (avoids circular DDL FK)"
        TIMESTAMPTZ last_message_at
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    conversation_participants {
        BIGINT conversation_id PK_FK
        BIGINT user_id PK_FK
        BIGINT peer_user_id FK "Non-null for 1:1 fast lookup"
        VARCHAR role "owner | member"
        VARCHAR request_status "accepted | pending_request | declined"
        TIMESTAMPTZ request_responded_at
        BIGINT last_read_message_id
        TIMESTAMPTZ last_read_at
        INTEGER unread_count "Atomic counter >= 0"
        BIGINT last_activity_msg_id "Denormalized for index-only inbox sort"
        TIMESTAMPTZ last_activity_at "Denormalized for index-only inbox sort"
        TIMESTAMPTZ muted_until "P2"
        TIMESTAMPTZ archived_at "P2"
        TIMESTAMPTZ pinned_at "P2"
        TIMESTAMPTZ joined_at
    }

    messages {
        BIGINT id PK
        BIGINT conversation_id FK
        BIGINT sender_user_id FK
        TEXT body_text "NULL allowed only if media_asset_id in P2"
        VARCHAR client_message_id "Idempotency UUID per sender+conv"
        BIGINT media_asset_id FK "P2 nullable"
        BIGINT reply_to_message_id FK "P2 nullable"
        TIMESTAMPTZ delivered_at "P1 optional / P2"
        TIMESTAMPTZ legacy_read_at "Preserved per-message read_at ONLY for rows migrated from direct_messages"
        TIMESTAMPTZ edited_at "P2 nullable"
        TIMESTAMPTZ deleted_for_everyone_at "P2 nullable"
        TIMESTAMPTZ created_at
    }

    message_deletions {
        BIGINT message_id PK_FK
        BIGINT user_id PK_FK
        TIMESTAMPTZ deleted_at
    }

    messaging_rate_limits {
        VARCHAR bucket_key PK "msg:burst|hourly|req_daily:{userId}"
        INTEGER request_count "Atomic counter >= 0"
        TIMESTAMPTZ window_started_at
        TIMESTAMPTZ window_expires_at "Indexed for TTL cleanup"
        TIMESTAMPTZ updated_at
    }
```

---

## 3. مواصفات الجداول والقيود بدقة (التصميم المنطقي — بدون تنفيذ SQL)

### 3.1 جدول `conversations`
| العمود | النوع والقيود | الغرض الهندسي |
| :--- | :--- | :--- |
| `id` | `BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY` | معرّف فريد آمن للترحيل (`BIGINT` يُسلسل كـ `string` في TypeScript دائمًا) |
| `conversation_type` | `VARCHAR(10) NOT NULL DEFAULT 'direct' CHECK (conversation_type IN ('direct', 'group'))` | دعم 1:1 في P0/P1 وجاهزية المجموعات في P2 |
| `direct_pair_key` | `VARCHAR(45)` | مفتاح قياسي للمحادثات الثنائية بصيغة `LEAST(u1,u2) || ':' || GREATEST(u1,u2)`؛ مع قيد `CHECK ((conversation_type = 'direct') = (direct_pair_key IS NOT NULL))` |
| `title` | `VARCHAR(120)` | عنوان للمجموعات المستقبلية (`NULL` للثنائية) |
| `created_by` | `BIGINT REFERENCES users(id) ON DELETE SET NULL` | منشئ المحادثة (أول مرسل) |
| `last_message_id` | `BIGINT` | آخر رسالة مرئية في المحادثة (مرجع منطقي لـ `messages.id` يُحدَّث ذريًا داخل المعاملة؛ متعمَّد دون قيد FK دائري لتجنب تعقيد DDL وحالات القفل الدائري على PostgreSQL وPGlite) |
| `last_message_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | طابع آخر نشاط للترتيب والـ Cursor |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | تدقيق زمني |

### 3.2 جدول `conversation_participants`
| العمود | النوع والقيود | الغرض الهندسي |
| :--- | :--- | :--- |
| `conversation_id` | `BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` | جزء من المفتاح الأساسي المركّب |
| `user_id` | `BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | المشارك صاحب الصف (`PRIMARY KEY (conversation_id, user_id)`) |
| `peer_user_id` | `BIGINT REFERENCES users(id) ON DELETE CASCADE` | الطرف الآخر في 1:1 (`CHECK (peer_user_id IS NULL OR peer_user_id <> user_id)`). يلغي الحاجة لـ Self-Join ثقيل في استعلام صندوق الوارد وفحص الحظر الثنائي! |
| `role` | `VARCHAR(10) NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member'))` | جاهزية أدوار المجموعات في P2 |
| `request_status` | `VARCHAR(20) NOT NULL DEFAULT 'accepted' CHECK (request_status IN ('accepted', 'pending_request', 'declined'))` | حالة الطلب **لهذا المشارك نفسه (`viewerRequestStatus`)**: تكون `'accepted'` دائمًا للمرسل المبادر، وتكون `'pending_request'` أو `'declined'` على صف **المستلم** عند تطبيق سياسة `message_requests`. يُشتق منها في API حقلان غير ملتبسين: `viewerRequestStatus` (صف المشاهد) و`peerRequestState` (صف الطرف المقابل مُنقّىً بإخفاء `'declined'` إلى `'pending'` في القراءة والبث). |
| `request_responded_at` | `TIMESTAMPTZ` | وقت قبول أو رفض طلب المراسلة |
| `last_read_message_id` | `BIGINT NOT NULL DEFAULT 0` | أعلى `message.id` وصلت إليه قراءة هذا المشارك (يتحرك للأمام فقط `GREATEST`) |
| `last_read_at` | `TIMESTAMPTZ` | وقت آخر تعليم قراءة |
| `unread_count` | `INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0)` | عدّاد الرسائل غير المقروءة لهذه المحادثة — يُحدَّث ذريًا داخل نفس المعاملة |
| `last_activity_msg_id` | `BIGINT NOT NULL DEFAULT 0` | معرّف آخر رسالة في المحادثة (مُزامن ذريًا مع `conversations.last_message_id`) لفرز صندوق الوارد بالفهرس مباشرة |
| `last_activity_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | طابع آخر نشاط في المحادثة (مُزامن ذريًا مع `conversations.last_message_at`) لتمكين Cursor Pagination بلا Sort في الذاكرة |
| `muted_until` / `archived_at` / `pinned_at` | `TIMESTAMPTZ` (اختيارية) | أعمدة خفيفة خاملة في P0/P1، مفعّلة في P2 دون تعديل لاحق للجدول |
| `joined_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | تاريخ الانضمام |

### 3.3 جدول `messages`
| العمود | النوع والقيود | الغرض الهندسي |
| :--- | :--- | :--- |
| `id` | `BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY` | **يحافظ حرفيًا على أرقام `direct_messages.id` القديمة عند الترحيل** لمنع كسر أي مؤشر أو مرجع قائم |
| `conversation_id` | `BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` | ربط مباشر بالمحادثة |
| `sender_user_id` | `BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | المرسل |
| `body_text` | `TEXT` | نص الرسالة؛ قيد سلامة: `CHECK ((body_text IS NOT NULL AND LENGTH(TRIM(body_text)) > 0 AND CHAR_LENGTH(body_text) <= 2000) OR media_asset_id IS NOT NULL)` |
| `client_message_id` | `VARCHAR(64)` | مفتاح منع الازدواجية (UUID من العميل أو ترويسة `Idempotency-Key`)؛ يُفرض تفرده عبر `uq_messages_idempotency` ويُدعم بتحقق مزدوج تحت قفل `FOR UPDATE` مع `SAVEPOINT sp_msg_quota_insert` وسقوط آمن عند `23505` لإرجاع الرسالة الأصلية دون استهلاك حصة مكررة (`R-13`). |
| `media_asset_id` | `BIGINT REFERENCES media_assets(id) ON DELETE SET NULL` | جاهزية المرفقات في P2 (معطل في مخطط Zod بـ P0/P1) |
| `reply_to_message_id` | `BIGINT REFERENCES messages(id) ON DELETE SET NULL` | جاهزية الرد على رسالة في P2 |
| `delivered_at` | `TIMESTAMPTZ` | طابع تسليم الرسالة للجهاز (قابل للتفعيل في P1/P2) |
| `legacy_read_at` | `TIMESTAMPTZ` | **حفظ الطابع الزمني الدقيق لكل رسالة مرحّلة من `direct_messages.read_at` فقط**؛ يكون `NULL` دائمًا لكل رسالة جديدة تُنشأ بعد الترحيل `008`. |
| `edited_at` / `deleted_for_everyone_at` | `TIMESTAMPTZ` | جاهزية التعديل والحذف للجميع في P2 |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | وقت الإنشاء |

> **قاعدة احتساب `readAt` القياسية وحماية دقة الطوابع الزمنية التاريخية:**  
> 1. **بوابة الخصوصية أولًا:** إذا كانت حالة صف المستلم في `conversation_participants` ليست `'accepted'` (`pending_request` أو `declined`)، يُخفى `readAt` تمامًا عن المرسل (`readAt = null`, `deliveryStatus = 'sent'`).  
> 2. **الرسائل المرحّلة القديمة (`m.legacy_read_at IS NOT NULL`):** يُعاد `m.legacy_read_at` حرفيًا لحفظ الطابع الزمني التاريخي الدقيق لكل رسالة قديمة دون استبداله بآخر تاريخ قراءة للمحادثة!  
> 3. **الرسائل الجديدة (أو الرسائل القديمة التي لم تكن مقروءة قبل الترحيل وقُرئت بعده):** إذا كان `m.id <= recipient_participant.last_read_message_id` فـ `readAt = recipient_participant.last_read_at`، وإلا `null`.  
> بهذا نجمع بين **دقة 100% للطوابع التاريخية المرحّلة** وبين **أداء $O(1)$ لتعليم القراءة الجديدة** (تحديث صف واحد في `conversation_participants` بدل قفل مئات صفوف `messages`)!

### 3.4 جدول `message_deletions` (جاهزية P2)
- الأعمدة: `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE`، `user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`، `deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`، `PRIMARY KEY (message_id, user_id)`.
- يُنشأ في المخطط المعياري منذ الترحيل الأول ليكون جاهزًا لحذف «لدي فقط» في P2 دون الحاجة لترحيل إضافي.

### 3.5 توسعة `notification_preferences` (للمشكلة C-10)
- إضافة عمود واحد فقط إلى `notification_preferences`:
  - `messages_push BOOLEAN NOT NULL DEFAULT TRUE`
- متوافق عكسيًا 100% مع الصفوف القائمة (تأخذ تلقائيًا `TRUE`).

### 3.6 تدقيق جدول `auth_rate_limits` وتبرير الجدول المخصّص `messaging_rate_limits` (`R-15`)

#### (أ) نتائج التدقيق الميداني لجدول `auth_rate_limits` القائم
بفحص التعريف الفعلي للجدول في [`001_r1_identity_rbac_audit.sql:148-155`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/001_r1_identity_rbac_audit.sql#L148-L155) وكافة استدعاءات [`RateLimitService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts) عبر `apps/api/src/`:
- **البنية القائمة:** `auth_rate_limits (bucket_key VARCHAR(255) PRIMARY KEY, failed_count INTEGER >= 0, escalation_level SMALLINT >= 0, window_started_at TIMESTAMPTZ, locked_until TIMESTAMPTZ, updated_at TIMESTAMPTZ)` — **بلا عمود `window_expires_at` وبلا أي فهرس ثانوي على `updated_at` أو الانتهاء**.
- **النطاقات الـ 13 النشطة حاليًا في `auth_rate_limits`:**
  - أقفال المصادقة والتصعيد (`assertNotLocked` / `recordFailure` / `clearBuckets` — `NFR-02`): `login:id:*`، `login:ip:*`، `otp_verify:*`، `otp_verify_ip:*`.
  - حصص ساعية قائمة (`assertAndConsumeHourlyQuota`): `otp_req:*`، `email_req:*`، `pwd_reset_req:*`، `post_create:*`، `comment_create:*`، `reel_create:*`، `reel_comment:*`، `friend_req:*`، `follow:*`.
- **أسباب عدم ملاءمة `auth_rate_limits` لحصص المراسلات عالية التكرار ومتعددة النوافذ:**
  1. **غياب `window_expires_at` وفهرس التنظيف وخطر التداخل مع أمن المصادقة (`NFR-02`):** تنشئ المراسلات 3 نطاقات بنوافذ متباينة (`60s` / `3600s` / `86400s`) لكل مرسل نشط. تنظيف الصفوف المنتهية من `auth_rate_limits` يتطلب إما مسحًا كاملًا لجدول المصادقة أو خطرًا أمنيًا مباشرًا بمسح صفوف قفل تسجيل الدخول (`locked_until > NOW()`) ونوافذ التصعيد ذات الـ 24 ساعة في حال أي خطأ في تصفية البادئة!
  2. **اقتران القفل المعاملاتي وتضخم الكتابة (`Write Amplification & Autovacuum`) مع جدول المصادقة:** تُستهلك حصص المراسلات **داخل معاملة `POST /messages` وتحت `SAVEPOINT sp_msg_quota_insert` (`R-13`)** بمعدل كتابة أعلى بكثير من عمليات المصادقة والمنشورات؛ ما يخلط ضغط الكتابة والصفوف الميتة (Dead Tuples) مع الجدول الأمني الحرج لتقييد هجمات Argon2id (`NFR-02`).
  3. **عدم ذرية الدالة الحالية ومحدوديتها:** `assertAndConsumeHourlyQuota` الحالية تنفّذ `SELECT` ثم `INSERT/UPDATE` بصورة غير ذرية، ومقيّدة بنافذة ساعة ثابتة (`3_600_000ms`) دون قبول `tx` معاملاتي.
  4. **التباس دلالي وتشغيلي:** استخدام أعمدة `failed_count` و`escalation_level` و`locked_until` لحصص دردشة سليمة يُشوّش على المراقبة الأمنية وتشخيص حوادث الاختراق.

#### (ب) الحل المعتمد: جدول مخصّص خفيف `messaging_rate_limits` داخل الترحيل `008`
بما أن الترحيل `008` مُقرَّر بالفعل لإنشاء الجداول المعيارية للمراسلات، فإن إضافة جدول `messaging_rate_limits` **إضافي صرف (Purely Additive)** لا يحتاج ترحيل بيانات تاريخية (`Zero Backfill`)، متوافق 100% مع PostgreSQL 16 وPGlite، ويُحذف بأمان تام عند التراجع (`DROP TABLE IF EXISTS messaging_rate_limits;`) دون فقد أي محتوى مستخدمين، ويحقق **عزلًا فيزيائيًا كاملًا عن `auth_rate_limits`**.

| العمود | النوع والقيود | الغرض الهندسي |
| :--- | :--- | :--- |
| `bucket_key` | `VARCHAR(128) PRIMARY KEY` | مفتاح النطاق المعزول (`msg:burst:{userId}`, `msg:hourly:{userId}`, `msg:req_daily:{userId}`) |
| `request_count` | `INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0)` | العدّاد الذري للرسائل/الطلبات داخل النافذة النشطة |
| `window_started_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | طابع بدء النافذة الثابتة الحالية |
| `window_expires_at` | `TIMESTAMPTZ NOT NULL` | طابع انتهاء النافذة الدقيق لحساب `Retry-After` وتنظيف الصفوف المنتهية بفهرس مباشر |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | آخر تحديث ذري للعداد |

#### (ج) الضمانات الست التشغيلية لـ `messaging_rate_limits`
1. **عزل النطاقات (`Namespace Isolation`):** عزل فيزيائي كامل عن جدول `auth_rate_limits`، مع بادئات قياسية حصريّة داخل الجدول (`msg:burst:{userId}` ← `msg:hourly:{userId}` ← `msg:req_daily:{userId}`) تُستهلك دائمًا بهذا الترتيب الحتمي الثابت (منعًا للـ Deadlock) بعد أقفال المحادثة وداخل `SAVEPOINT sp_msg_quota_insert`.
2. **التحديث الذري وإعادة ضبط النافذة (`Atomic Counter Update & Window Reset` — عبارة SQL واحدة):**
   - `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at, updated_at) VALUES ($1, 1, NOW(), NOW() + make_interval(secs => $2::int), NOW())`
   - `ON CONFLICT (bucket_key) DO UPDATE SET request_count = CASE WHEN messaging_rate_limits.window_expires_at <= NOW() THEN 1 ELSE messaging_rate_limits.request_count + 1 END, window_started_at = CASE WHEN messaging_rate_limits.window_expires_at <= NOW() THEN NOW() ELSE messaging_rate_limits.window_started_at END, window_expires_at = CASE WHEN messaging_rate_limits.window_expires_at <= NOW() THEN NOW() + make_interval(secs => $2::int) ELSE messaging_rate_limits.window_expires_at END, updated_at = NOW()`
   - `WHERE messaging_rate_limits.window_expires_at <= NOW() OR messaging_rate_limits.request_count < $3 RETURNING request_count, window_started_at, window_expires_at;`
   - **دلالة `WHERE` الحاسمة:** عند بلوغ السقف (`window_expires_at > NOW() AND request_count >= $3`) يُعيد الاستعلام **0 صفوف دون كتابة WAL أو صفوف ميتة** أثناء هجمات الإغراق، وتضمن آلية EvalPlanQual في PostgreSQL انضباطًا ذريًا 100% تحت التزامن وعبر النسخ المتعددة (`pg_notify`) وPGlite!
3. **حساب `Retry-After` الدقيق:** عند إرجاع 0 صفوف، يُنفَّذ استعلام مفتاح أساسي لصف واحد: `SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_expires_at - NOW()))))::int AS retry_after_seconds FROM messaging_rate_limits WHERE bucket_key = $1` (وبقيمة احتياطية `1` ثانية إن انتهت النافذة في نفس اللحظة)، ويُمرَّر إلى `Errors.rateLimited(...)` (رأس `Retry-After` + حقل `error.retryAfterSeconds`).
4. **تنظيف الصفوف المنتهية (`TTL Cleanup`):** فهرس `idx_messaging_rate_limits_expires ON messaging_rate_limits (window_expires_at)` + مسح دوري بدفعات محكومة (`DELETE FROM messaging_rate_limits WHERE bucket_key IN (SELECT bucket_key FROM messaging_rate_limits WHERE window_expires_at < NOW() - INTERVAL '1 hour' LIMIT 1000)`) — لا يلمس `auth_rate_limits` أبدًا!
5. **التوافق الخلفي الكامل (`100% Backward Compatibility`):** يبقى جدول `auth_rate_limits` (`001`) وجميع دوال `RateLimitService` الحالية (`assertNotLocked`, `recordFailure`, `clearBuckets`, `assertAndConsumeHourlyQuota`) وكافة المستدعين الـ 13 الحاليين **بلا أي تعديل**؛ وتُضاف دالتان معزولتان فقط على `RateLimitService`: `assertAndConsumeMessagingQuota(exec, ...)` و`purgeExpiredMessagingBuckets(limit)`.

---

## 4. استراتيجية الفهارس وتصنيف اختبارات القبول (`R-14` و`R-15`: 6 فهارس مراسلات أساسية + 1 فهرس تنظيف TTL = 7 فهارس في الترحيل `008`)

جميع الفهارس السبعة أدناه موحّدة التسمية عبر الوثائق (`03`، `06`، `07`)، ومتوافقة 100% مع PostgreSQL 16 وPGlite (بلا `CONCURRENTLY` وبلا صيغة `INCLUDE`). وتُفصل بصرامة إلى **3 فئات وظيفية** تمنع الخلط بين فهارس التفرد وفهارس خطط الاستعلام:

### المجموعة (أ) — فهرسا التفرد الجزئيان (`2 Unique Partial Indexes` — اختبارات صحة وتزامن، وليس `EXPLAIN` أداء)
| الاسم القياسي للفهرس | الجدول والأعمدة | الضمان الذي يفرضه |
| :--- | :--- | :--- |
| `uq_conversations_direct_pair` | `conversations (direct_pair_key) WHERE conversation_type = 'direct'` | منع إنشاء محادثتين 1:1 لنفس الزوج تحت التزامن (Find-or-Create آمن ضد Race Condition). |
| `uq_messages_idempotency` | `messages (conversation_id, sender_user_id, client_message_id) WHERE client_message_id IS NOT NULL` | ضمان عدم ازدواجية الرسائل عند إعادة المحاولة والتزامن (Idempotency) على مستوى قاعدة البيانات مع سقوط آمن `23505` تحت `SAVEPOINT` (`R-13`). |

### المجموعة (ب) — فهارس الأداء وخطط الاستعلام الأربعة (`4 Query-Plan Indexes` — اختبارات `EXPLAIN (ANALYZE, BUFFERS)`)
| الاسم القياسي للفهرس | الجدول والأعمدة | الاستعلام الذي يخدمه بالضبط |
| :--- | :--- | :--- |
| `idx_conv_part_inbox_order` | `conversation_participants (user_id, request_status, last_activity_at DESC, conversation_id DESC)` | استعلام صندوق الوارد (`folder='inbox'`) وصندوق الطلبات (`folder='requests'`) بـ Cursor Pagination مع ترتيب فوري بالفهرس دون أي Sort على `conversation_participants`، وحساب `pendingRequestsCount`. |
| `idx_conv_part_user_unread` | `conversation_participants (user_id, request_status, peer_user_id, unread_count) WHERE unread_count > 0` | حساب `totalUnread` الشامل لجميع المحادثات المقبولة ذات `unread_count > 0` مع استبعاد المحظورين عبر `peer_user_id` مباشرة (فهرس جزئي قياسي متوافق 100% مع PGlite وPostgreSQL 16). |
| `idx_conv_part_user_peer` | `conversation_participants (user_id, peer_user_id) WHERE peer_user_id IS NOT NULL` | حل سريع $O(\log n)$ لتحويل `:peerUserId` في مسار التوافق `/messages/:peerUserId` إلى `conversation_id`. |
| `idx_messages_conv_id_desc` | `messages (conversation_id, id DESC)` | يخدم التحميل الأولي للأحدث (`ORDER BY id DESC LIMIT 41`)، والترقيم الخلفي (`id < $beforeId ORDER BY id DESC LIMIT 41`)، والاسترداد الأمامي (`id > $sinceId ORDER BY id ASC LIMIT 101`) عبر Index Scan صاعد أو هابط. |

### المجموعة (ج) — فهرس التنظيف الدوري لحدود المعدل (`1 TTL Cleanup Index`)
| الاسم القياسي للفهرس | الجدول والأعمدة | الاستعلام الذي يخدمه بالضبط |
| :--- | :--- | :--- |
| `idx_messaging_rate_limits_expires` | `messaging_rate_limits (window_expires_at)` | مسح دفعات الصفوف المنتهية (`WHERE window_expires_at < NOW() - INTERVAL '1 hour' LIMIT 1000`) دون مسح كامل لجدول `messaging_rate_limits`. |

### 4.1 فصل معايير القبول: اختبارات قيود التفرد مقابل اختبارات `EXPLAIN (ANALYZE, BUFFERS)` (`R-14`)

> **قاعدة مخطِّط PostgreSQL (إلغاء الحظر الأعمى على `Seq Scan`):**  
> **لا يُفرض حظر شامل أعمى على ظهور `Seq Scan` في كامل خطة `EXPLAIN`؛** لأن مخطِّط PostgreSQL القائم على التكلفة يختار بصورة صحيحة ومثلى `Seq Scan` على الجداول المرافقة الصغيرة (مثل `users` ذي الـ 50 صفًا أو `blocks` الصغير/الفارغ في بيئة الاختبار). بديلًا عن الحظر الأعمى، تُطبَّق **معايير قبول مخصّصة لكل استعلام** بعد تنفيذ `ANALYZE` على عيّنة قياس واقعية (**50,000 رسالة**، **200+ محادثة**، **50+ مستخدمًا**، و**5,000 صف منتهي في `messaging_rate_limits`**):

#### 1) معايير قبول المجموعة (أ) — اختبارات صحة قيود التفرد والتزامن (Phase 2A + Phase 2B)
- **`uq_conversations_direct_pair`:** إدراج متزامن (`Promise.all`) لنفس `direct_pair_key` يثبت قبول صف واحد فقط وتجاوز الباقي عبر هدف التعارض الجزئي المصحّح لـ PostgreSQL 16: `ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` (مع اختبار سلبي يثبت رفض `ON CONFLICT (direct_pair_key) DO NOTHING` بدون الشرط الجزئي بـ `SQLSTATE 42P10`، و0 أزواج مكررة).
- **`uq_messages_idempotency`:** إدراج متزامن لنفس `(conversation_id, sender_user_id, client_message_id)` يثبت فرض `SQLSTATE 23505` على مستوى قاعدة البيانات، وإرجاع رسالة واحدة فقط في طبقة الخدمة مع إشعار واحد وحدث واحد واستهلاك حصة Rate Limit واحدة (`R-13`).

#### 2) معايير قبول المجموعة (ب) والمجموعة (ج) — جدول خطط التنفيذ والزمن والصفحات (`EXPLAIN (ANALYZE, BUFFERS)`)
| الاستعلام المستهدف | خطة التنفيذ المطلوبة تحديدًا | سقف زمن التنفيذ (`p95`) | سقف الصفحات (`shared hit + read`) |
| :--- | :--- | :---: | :---: |
| **`listConversations`** (`Inbox` / `Requests`, `LIMIT 26`) | `Index Scan` أو `Index Only Scan` على `conversation_participants` باستخدام **`idx_conv_part_inbox_order`**، بلا `Sort` على `conversation_participants`، وبلا `Seq Scan` على `messages` *(يُسمح بـ `Seq Scan` على الجداول الصغيرة المرافقة مثل `blocks`/`users` في عيّنات صغيرة)* | `< 20ms` (PGlite)<br>`< 50ms` (PG) | `<= 150` صفحة (فهرس + 26 جلب PK لآخر رسالة) |
| **`getMessages`** (`Initial LIMIT 41`, `beforeId LIMIT 41`, `sinceId LIMIT 101`) | `Index Scan` (أو `Index Scan Backward`) على `messages` باستخدام **`idx_messages_conv_id_desc`** — **صفر `Seq Scan` على `messages`** | `< 15ms` (PGlite)<br>`< 40ms` (PG) | `<= 60` صفحة (`LIMIT 41`)<br>`<= 120` صفحة (`sinceId LIMIT 101`) |
| **`computeUnreadTotals`** (`accepted` + `unread_count > 0`) | `Index Scan` أو `Index Only Scan` (أو `Bitmap Index Scan` عند كثافة عالية) على `conversation_participants` باستخدام **`idx_conv_part_user_unread`** — **صفر `Seq Scan` على `messages`** | `< 15ms` (PGlite)<br>`< 40ms` (PG) | `<= 40` صفحة على `conversation_participants` |
| **`resolveByPeer`** (`user_id = $1 AND peer_user_id = $2`) | `Index Scan` أو `Index Only Scan` على `conversation_participants` باستخدام **`idx_conv_part_user_peer`** | `< 5ms` (PGlite)<br>`< 15ms` (PG) | `<= 10` صفحات |
| **`purgeExpiredMessagingBuckets`** (`window_expires_at < NOW() - 1h LIMIT 1000`) | `Index Scan` على `messaging_rate_limits` باستخدام **`idx_messaging_rate_limits_expires`** — **صفر `Seq Scan` على `messaging_rate_limits`** بعد زرع 5,000 صف منتهي + `ANALYZE` | `< 40ms` (PGlite & PG — دفعة تنظيف خلفية لـ 1000 صف شاملةً كلفة `EXPLAIN ANALYZE` في WASM) | `<= 100` صفحة |

---

## 5. خطة الترحيل الآمن وحماية البيانات القديمة (Zero-Loss Migration Plan)

### 5.1 توافق PGlite وPostgreSQL 16
- يقرأ [`DatabaseService.runMigrationsInternal`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/database.service.ts#L397-L430) ملفات `.sql` المرتبة أبجديًا من `apps/api/src/db/migrations/` (الترحيل القادم سيكون `008_messaging_normalized_schema.sql` — **لا يُنشأ في هذه المرحلة**).
- القواعد الصارمة للتوافق المزدوج:
  1. **ممنوع `CREATE INDEX CONCURRENTLY`** داخل ملف الترحيل التلقائي (يفشل داخل كتلة معاملة متعددة العبارات في `pg` وفي `pglite`).
  2. **ممنوع صيغ PostgreSQL غير المدعومة في PGlite** (مثل `INCLUDE` في الفهارس ما لم تُختبر فعليًا على `@electric-sql/pglite@0.2.17`؛ لذا نستخدم فهرسًا مركبًا قياسيًا `(user_id, request_status, peer_user_id, unread_count) WHERE unread_count > 0`).
  3. **استخدام `GENERATED BY DEFAULT AS IDENTITY`** على `messages.id` مع إعادة ضبط التسلسل عبر `setval(pg_get_serial_sequence('messages', 'id'), COALESCE((SELECT MAX(id) FROM messages), 1), (SELECT COUNT(*) > 0 FROM messages))`.

### 5.2 خطوات تحويل البيانات القديمة من `direct_messages` (بلا فقدان لحرف واحد)
تُنفّذ جميع الخطوات داخل كتلة ترحيل ذرية قابلة للتكرار (`Idempotent`):

1. **إنشاء الجداول الجديدة والفهارس السبعة** (`conversations`, `conversation_participants`, `messages`, `message_deletions`, `messaging_rate_limits` + الفهارس السبعة في القسم 4) + إضافة `messages_push` في `notification_preferences` (دون أي تعديل على `auth_rate_limits`).
2. **توليد المحادثات الثنائية من الأزواج الموجودة في `direct_messages`:**
   - لكل زوج فريد `(LEAST(sender_user_id, recipient_user_id), GREATEST(sender_user_id, recipient_user_id))`:
     - `direct_pair_key = LEAST(...)::text || ':' || GREATEST(...)::text`
     - `created_by` = مرسل أول رسالة (`MIN(id)`) في الزوج
     - `last_message_id` = `MAX(id)` في الزوج
     - `last_message_at` = `created_at` لآخر رسالة في الزوج
     - `created_at` = `MIN(created_at)` في الزوج
     - الإدراج بـ **`ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`** (مطابقة صريحة لشرط الفهرس الجزئي `uq_conversations_direct_pair` في PostgreSQL 16 وPGlite).
3. **ترحيل صفوف الرسائل بالحفاظ الحرفي على `id` و`created_at` و`read_at` (`legacy_read_at`):**
   - إدراج كل صف من `direct_messages` في `messages` بنفس `id`, `sender_user_id`, `body_text`, `created_at`، مع **نسخ `dm.read_at` حرفيًا إلى `messages.legacy_read_at`** وربط `conversation_id` عبر `direct_pair_key` (`ON CONFLICT (id) DO NOTHING`).
   - إعادة ضبط sequence لـ `messages.id` إلى `MAX(id)` عبر `setval`.
4. **بناء صفَّي المشاركين في `conversation_participants` لكل محادثة:**
   - **الحالة (`request_status`):** كل محادثة سابقة موجودة قبل الترحيل تُعامل كـ **`'accepted'`** للطرفين (لأنها كانت بالفعل محادثات مفتوحة في الصندوق الوارد قبل تفعيل ميزة `message_requests`؛ تفاديًا لمفاجأة المستخدمين باختفاء محادثاتهم القائمة!).
   - **حفظ حالة القراءة القديمة (`read_at`):**
     - لكل مشارك `U` مع الطرف المقابل `P`:
       - `last_read_message_id = COALESCE(MAX(dm.id) FILTER (WHERE dm.sender_user_id = P AND dm.recipient_user_id = U AND dm.read_at IS NOT NULL), 0)`
       - `last_read_at = MAX(dm.read_at) FILTER (WHERE dm.sender_user_id = P AND dm.recipient_user_id = U AND dm.read_at IS NOT NULL)`
       - `unread_count = COUNT(*) FILTER (WHERE dm.sender_user_id = P AND dm.recipient_user_id = U AND dm.read_at IS NULL)`
       - `last_activity_at` و`last_activity_msg_id` من آخر رسالة في المحادثة.
   - *(ملاحظة أمان للبيانات الانتقالية: بفضل عمود `messages.legacy_read_at`، حتى لو وُجدت حالة نادرة في بيانات قديمة لرسالة أقدم غير مقروءة تليها رسالة أحدث مقروءة أو رسائل قُرئت في أوقات مختلفة، تُحفظ الطوابع الزمنية الأصلية بدقة 100%، ويُكتشف أي شذوذ غير أحادي الاتجاه في الفحص رقم 9 أدناه!)*
5. **الإبقاء على `direct_messages` سليمًا كمرجع احتياطي (Non-Destructive):**
   - **لا يُحذف `direct_messages` في ترحيل `008`!** يبقى للقراءة المرجعية والتحقق والتراجع الآمن طوال فترة التثبيت، ولا يُفكّر في أرشفته/حذفه إلا في ترحيل منفصل لاحق (`009+`) بعد التحقق الإنتاجي الكامل.

### 5.3 حزمة فحوصات التحقق الشاملة قبل وبعد الترحيل (10-Point Verification Checksums)
يجب تشغيل جميع الفحوصات العشرة آليًا داخل اختبارات الترحيل وقبل اعتماد الإنتاج (النتيجة المطلوبة: **0 اختلافات** في كل بند):
1. **تطابق عدد الرسائل:** `SELECT COUNT(*) FROM direct_messages` === `SELECT COUNT(*) FROM messages`.
2. **تطابق أقصى وأدنى معرّف:** `MIN(id)` و`MAX(id)` متطابقان تمامًا بين الجدولين.
3. **تطابق عدد الأزواج:** عدد الأزواج الفريدة في `direct_messages` === `SELECT COUNT(*) FROM conversations WHERE conversation_type = 'direct'`.
4. **تطابق عدد المشاركين:** `SELECT COUNT(*) FROM conversation_participants` === `2 * COUNT(conversations)`.
5. **تطابق إجمالي غير المقروء:** `SELECT COUNT(*) FROM direct_messages WHERE read_at IS NULL` === `SELECT SUM(unread_count) FROM conversation_participants`.
6. **تطابق غير المقروء لكل زوج `(recipient, sender)` على حدة (يمنع أخطاء التبديل المتعاكس):** استعلام `FULL OUTER JOIN` بين تجميع `direct_messages WHERE read_at IS NULL GROUP BY recipient_user_id, sender_user_id` وصفوف `conversation_participants` حيث `unread_count > 0` يجب أن يعيد **0 صفوف مخالفة**.
7. **تطابق `last_read_message_id` و`last_read_at` لكل مشارك:** مقارنة `MAX(dm.id)` و`MAX(dm.read_at)` للرسائل المقروءة لكل `(recipient_user_id, sender_user_id)` ضد `conversation_participants.last_read_message_id` و`last_read_at` يجب أن تعيد **0 صفوف مخالفة**.
8. **تطابق ملخص المحادثة وآخر نشاط (`conversations` و`conversation_participants`):** التحقق من أن `conversations.last_message_id`, `conversations.last_message_at`, `conversations.created_by`، وكذلك `conversation_participants.last_activity_msg_id` و`last_activity_at` تطابق `MAX(dm.id)` و`created_at` و`MIN(dm.id)` في `direct_messages` لكل زوج (**0 صفوف مخالفة**).
9. **تطابق بصمة الصف الكامل (Full-Row Tuple Hash) وفحص القراءة غير الأحادية:**
   - التحقق من تطابق بصمة الصف الشاملة للحقول الستة `(id, sender_user_id, recipient_user_id, body_text, created_at, read_at/legacy_read_at)` — تُحسَب بمجموعات مجزأة (`chunked per 10,000 IDs`) في الإنتاج لتفادي استهلاك الذاكرة في `string_agg`، مع فحص `md5(string_agg(...))` كامل في بيئة الاختبار.
   - فحص الشذوذ غير الأحادي: `SELECT COUNT(*) FROM direct_messages dm JOIN conversation_participants cp ON cp.user_id = dm.recipient_user_id AND cp.peer_user_id = dm.sender_user_id WHERE dm.read_at IS NULL AND dm.id < cp.last_read_message_id` (المتوقع `0`؛ وإن تجاوز `0` يُوثَّق وتبقى الرسائل محمية بـ `legacy_read_at`).
10. **استمرارية التسلسل (`Sequence Continuity`):** اختبار إدراج رسالة تجريبية داخل معاملة `ROLLBACK` بعد الترحيل للتأكد من أن `messages.id` المولَّد تلقائيًا أكبر حتمًا من `MAX(direct_messages.id)` بلا تصادم `PK`.

### 5.4 خطة التراجع الحامية للخصوصية عند الفشل (Privacy-Preserving Rollback Plan)
- **أثناء تنفيذ الترحيل (`008`):** بما أن الترحيل داخل معاملة واحدة، أي خطأ SQL يتسبب في `ROLLBACK` تلقائي يعيد قاعدة البيانات لحالتها السابقة تمامًا دون أي أثر.
- **بعد نجاح الترحيل واكتشاف خلل تشغيلي خطير (ضمن نافذة طوارئ مع تجميد كتابة مؤقت / Maintenance Mode):**
  1. **قبل الترحيل:** أخذ نسخة احتياطية كاملة (`pg_dump` في الإنتاج / نسخ مجلد `.data/yamna-pg` محليًا) **شرط إلزامي**.
  2. **عزل وحماية خصوصية طلبات المراسلة عند النسخ العكسي (منع تسريب الطلبات المعلّقة والمرفوضة إلى صندوق الوارد القديم!):**
     - **يُمنع منعًا باتًا** نسخ جميع صفوف `messages WHERE id > last_legacy_id` عشوائيًا إلى `direct_messages`؛ لأن النسخة القديمة من `SocialHubService` لا تعرف `message_requests` فستُظهر فورًا جميع الطلبات المعلّقة والمرفوضة في الصندوق الوارد الأساسي وتسرّب `read_at` و`dm:typing`!
     - **القاعدة الإلزامية لسكربت الاستعادة العكسي:**
       - **(أ) نسخ الرسائل المقبولة فقط إلى `direct_messages`:** تُنسَخ إلى `direct_messages` حصريًا الرسائل ذات `id > last_legacy_id` (أو غير الموجودة في `direct_messages`) التي ينتمي فيها **كلا المشاركَين إلى `request_status = 'accepted'`** ضمن محادثة `'direct'`، مع إعادة بناء `read_at` بدقة من `COALESCE(m.legacy_read_at, CASE WHEN m.id <= recipient_participant.last_read_message_id THEN recipient_participant.last_read_at ELSE NULL END)`، ثم إعادة ضبط تسلسل `direct_messages.id` عبر `setval(pg_get_serial_sequence('direct_messages', 'id'), ...)` لمنع أي تصادم `PK` عند عودة `SocialHubService` للكتابة.
       - **(ب) حجر رسائل الطلبات غير المقبولة أو المرفوضة (`Quarantine`):** تُنقل/تُؤرشف جميع الرسائل ذات `id > last_legacy_id` التي يكون فيها صف المستلم `'pending_request'` أو `'declined'` إلى جدول حجر معزول للقراءة فقط (`messaging_rollback_quarantine_messages`)؛ فلا يضيع أي سجل ولا يتسرب أي طلب معلّق أو مرفوض إلى الصندوق الوارد القديم!
  3. بعد اكتمال النسخ العكسي والحجر، يُحذف جدول عدّادات حدود المعدل العابرة بأمان (`DROP TABLE IF EXISTS messaging_rate_limits;` — بلا أي محتوى مستخدمين وبلا مساس بـ `auth_rate_limits`)، ثم يُزال سجل `008_messaging_normalized_schema.sql` من `schema_migrations` وتُعاد النسخة السابقة من `@yamna/api`.
  4. **اختبار التراجع الإلزامي في المرحلة 2A:** يجب أن يتحقق اختبار `messaging.migration.spec.ts` من أن تشغيل سكربت التراجع ينسخ الرسائل المقبولة بدقة إلى `direct_messages` ويُبقي **0 رسائل معلّقة و0 رسائل مرفوضة** داخل `direct_messages` (مع حفظها سليمة في جدول الحجر).

---

## 6. سياسة الحسابات المحذوفة ومجهولة الهوية (`anonymizeAccount`) — قرار معتمد (`PD-01 ✓`)

عند تنفيذ [`IdentityService.anonymizeAccount`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/identity/identity.service.ts#L1569-L1616)، يتحوّل حساب المستخدم إلى `account_status = 'deleted_anonymized'` ويُغيّر اسمه إلى `deleted_user_{id}` دون حذف صفه من `users`.
بعد استعراض الخيارات الثلاثة التالية للموازنة بين الخصوصية وحفظ سياق المحادثات وأدلة البلاغات المفتوحة، **تم اعتماد الخيار «أ» رسميًا في `PD-01`**:

| الخيار | الوصف الفني | المزايا | المخاطر / المقايضات |
| :--- | :--- | :--- | :--- |
| **الخيار أ (الموصى به هندسيًا للمنصات الاجتماعية)** | إبقاء الرسائل السابقة مرئية للطرف الآخر بهوية مجهولة («مستخدم محذوف» بدون صورة أو رابط ملف شخصي) في وضع **للقراءة فقط** (يُمنع إرسال رسائل جديدة)، مع إخفاء المحادثة من نتائج البحث. | يحفظ سياق محادثة الطرف الآخر وسجلات الإشراف القانونية، ويطابق سلوك WhatsApp/Telegram/Facebook، ويتجنب فقدان مفاجئ لمعلومات مهمة للطرف المقابل. | تبقى نصوص الرسائل السابقة محفوظة في القاعدة ما لم يطلب الطرف الآخر حذف المحادثة لديه. |
| **الخيار ب (خصوصية قصوى + حفظ بلاغات)** | استبدال `body_text` لرسائل المستخدم المحذوف بقيمة `NULL` مع وسم `anonymized_at` (ما لم تكن مرتبطة ببلاغ إشرافي مفتوح)، وإغلاق المحادثة. | أعلى درجة امتثال لمحو المحتوى الشخصي (Right to Erasure). | يكسر سياق المحادثة لدى الطرف الآخر ويحذف معلومات قد يحتاجها. |
| **الخيار ج (الحذف الكامل — غير مدعوم في المسار القياسي / استثنائي فقط)** | حذف صفوف `messages` و`conversation_participants` المرتبطة بالحساب نهائيًا. | أبسط تخزينيًا. | **غير مدعوم صراحةً في المسار القياسي للمنتج (مرفوض)** لأنه يتعارض مباشرةً مع `BR-MOD-07` و`BR-MSG-03` (حفظ الأدلة للبلاغات المفتوحة). لا يُجاز إلا كإجراء **تجاوز امتثال قانوني/تنظيمي استثنائي (Exceptional Compliance Override)** مشروط بوجود **0 بلاغات إشرافية مفتوحة** وتوثيق تدقيقي إلزامي في `audit_logs`. |

> **قرار مالك المنتج المعتمد (`PD-01 — APPROVED ✓` — متسق عبر الوثائق `03` و`06` و`07`):** اعتُمِد رسميًا **الخيار `أ` (مجهول الهوية «مستخدم محذوف» في وضع للقراءة فقط)** كسياسة المسار القياسي (مع إبقاء **الخيار `ب`** كبديل مدعوم قابل للترقية لاحقًا، وتثبيت **الخيار `ج` — الحذف الكامل** كخيار **غير مدعوم صراحةً في المسار القياسي** ومقتصر حصريًا على تجاوزات الامتثال القانوني الاستثنائية بشرط صفر بلاغات مفتوحة وتدقيق إلزامي). *(في P0/2A لا تُحذف البيانات القديمة، وتستمر الحماية عبر `VISIBLE_STATUSES_SQL` ويُفعَّل تطبيق السياسة المعتمدة عند تحديث `IdentityService.anonymizeAccount`).*
