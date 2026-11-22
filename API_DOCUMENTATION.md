# توثيق واجهات برمجة التطبيقات لمنصة يمنا (YAMNA — API Documentation)

> **الإصدار:** 1.4 (مواصفة الوحدات R1–R4 + مركز الصفحة الرئيسية التفاعلي `Social Hub` — 101 نقطة API منفَّذة ومختبرة)  
> **البادئة الأساسية:** `/api/v1`  
> **الصيغة:** `application/json; charset=utf-8`  
> **آخر تحديث:** 2026-11-20

---

## 1. معايير التصميم الموحدة

### 1.1 الترويسات القياسية (Headers)
| الترويسة | الاستخدام |
|---|---|
| `Authorization: Bearer <access_token>` | مصادقة الطلبات المحمية |
| `Accept-Language: ar \| en` | لغة رسائل الخطأ والتأكيد (الافتراضي `ar`) |
| `X-Request-Id` | معرّف تتبع الطلب (يُنشأ تلقائيًا إن لم يُرسل ويُعاد في الاستجابة) |
| `Idempotency-Key` | لمنع تكرار العمليات الحساسة (التسجيل المالي، إنشاء الموارد) |

### 1.2 غلاف الاستجابة الموحَّد
**عند النجاح (`2xx`):**
```json
{
  "ok": true,
  "data": {},
  "meta": {
    "requestId": "req_01J..."
  }
}
```
**عند الخطأ (`4xx` / `5xx`):**
```json
{
  "ok": false,
  "error": {
    "code": "AUTH_INVALID_CREDENTIALS",
    "message": "Invalid login credentials",
    "messageAr": "بيانات الدخول غير صحيحة",
    "details": []
  },
  "meta": {
    "requestId": "req_01J..."
  }
}
```

### 1.3 رموز الحالة القياسية
- `200 OK` / `201 Created`: نجاح العملية.
- `400 Bad Request`: خطأ تحقق في المدخلات (`VALIDATION_ERROR`).
- `401 Unauthorized`: رمز مفقود/منتهٍ/مبطل أو بيانات دخول خاطئة.
- `403 Forbidden`: المستخدم مصادَق عليه لكنه لا يملك الصلاحية أو حسابه مقيّد/غير موثّق.
- `404 Not Found`: المورد غير موجود أو مخفي بسبب الحظر الثنائي.
- `409 Conflict`: تعارض تفرد (اسم مستخدم/بريد/هاتف مستخدم مسبقًا) أو حالة غير صالحة.
- `422 Unprocessable Entity`: مخالفة قاعدة عمل (مثل عمر أقل من 18 عامًا).
- `429 Too Many Requests`: تجاوز حد المحاولات (مع ترويسة `Retry-After`).

---

## 2. مواصفة الوحدة الأولى (Release R1): الهوية، المصادقة، RBAC، والتدقيق

### 2.1 الصحة والنظام (System Health)
- **`GET /api/v1/health`** — عام  
  يتحقق من جاهزية التطبيق واتصال PostgreSQL.  
  الاستجابة `200`: `{ "status": "ok", "db": "connected", "driver": "pglite|pg", "timestamp": "..." }`

---

### 2.2 التسجيل والتحقق من القنوات (Registration & Verification)

#### 1) تسجيل حساب جديد
- **`POST /api/v1/auth/register`** — عام (`FR-01`)
- **المدخلات:**
  ```json
  {
    "fullName": "أحمد علي",
    "username": "ahmed_ye",
    "email": "ahmed@example.com",
    "phoneE164": "+967771234567",
    "password": "StrongPassword#2026",
    "birthDate": "2000-05-15",
    "gender": "male",
    "preferredLanguage": "ar",
    "acceptRules": true
  }
  ```
- **قواعد العمل:**
  - رفض من يقل عمره عن 18 سنة (`422 AGE_UNDER_18`).
  - رفض `acceptRules !== true` (`400`).
  - التحقق من تفرد `username`, `email`, `phoneE164` (`409`).
  - تجزئة كلمة المرور بـ `Argon2id` (19 MiB / 2 / 1).
  - إنشاء الحساب بحالة `pending_verification` + إصدار رمز تفعيل بريد (وOTP هاتف إن أُدخل الرقم) مجزّأ بـ `HMAC-SHA256`.
- **الاستجابة `201`:** بيانات الحساب الآمنة (دون `password_hash`) + القنوات التي أُرسل إليها التحقق.

#### 2) طلب/إعادة إرسال رمز OTP للهاتف
- **`POST /api/v1/auth/verify/phone/request`** — عام أو مصادق (`FR-02`, `NFR-01`, `NFR-02`)
- **المدخلات:** `{ "phoneE164": "+967771234567" }`
- **قواعد العمل:** حد أقصى **3 طلبات/ساعة** (`429 OTP_RATE_LIMIT_EXCEEDED`)، إبطال أي رمز OTP سابق غير مستخدم، صلاحية الرمز **5 دقائق**.

#### 3) تأكيد رمز OTP للهاتف
- **`POST /api/v1/auth/verify/phone/confirm`** — عام (`FR-02`)
- **المدخلات:** `{ "phoneE164": "+967771234567", "code": "123456" }`
- **قواعد العمل:** التحقق بـ `HMAC-SHA256` ومقارنة ثابتة الزمن؛ حد 5 محاولات فاشلة مع تأخير متضاعف؛ عند النجاح يضبط `phone_verified_at` ويُفعِّل الحساب إلى `active` وفق `AUTH_VERIFICATION_MODE`.

#### 4) طلب/إعادة إرسال رابط تفعيل البريد الإلكتروني
- **`POST /api/v1/auth/verify/email/request`** — عام (`FR-03`)
- **المدخلات:** `{ "email": "ahmed@example.com" }`

#### 5) تأكيد تفعيل البريد الإلكتروني
- **`POST /api/v1/auth/verify/email/confirm`** — عام (`FR-03`)
- **المدخلات:** `{ "email": "ahmed@example.com", "token": "..." }`
- **قواعد العمل:** يضبط `email_verified_at` ويُفعِّل الحساب إلى `active` إذا استُوفِي شرط التفعيل.

---

### 2.3 تسجيل الدخول والجلسات وتدوير الرموز (Login, Sessions & Rotation)

#### 6) تسجيل الدخول
- **`POST /api/v1/auth/login`** — عام (`FR-04`, `NFR-02`)
- **المدخلات:** `{ "identifier": "ahmed@example.com | +967771234567", "password": "...", "totpCode"?: "123456", "recoveryCode"?: "..." }`
- **قواعد العمل:**
  - فحص القفل المؤقت للمحاولات الفاشلة أولًا (`429 AUTH_RATE_LIMITED` مع `retryAfterSeconds`).
  - التحقق من كلمة المرور بـ Argon2id؛ عند الفشل زيادة عداد الفشل المزدوج (`identifier + IP`) وإرجاع `401 AUTH_INVALID_CREDENTIALS`.
  - فحص حالة الحساب:
    - `pending_verification` → `403 ACCOUNT_NOT_VERIFIED`
    - `suspended` → `403 ACCOUNT_SUSPENDED`
    - `deleted_anonymized` → `403 ACCOUNT_DELETED`
    - `deactivated` أو `deletion_scheduled` → إعادة التفعيل تلقائيًا إلى `active` وإلغاء طلب الحذف المعلّق!
  - إن كانت `2FA` مفعّلة ولم يُرسل `totpCode` أو `recoveryCode` → إرجاع `200` مع `{ "requiresTwoFactor": true }` (لا تُنشأ جلسة!).
  - عند النجاح: إنشاء جلسة `user_sessions` + إصدار `accessToken` (15m) + `refreshToken` (30d).

#### 7) تدوير رمز التحديث
- **`POST /api/v1/auth/refresh`** — عام (يحمل `refreshToken`)
- **المدخلات:** `{ "refreshToken": "..." }`
- **قواعد العمل:**
  - إذا كان الرمز قد استُخدم سابقًا (`revoked_at IS NOT NULL` و`revoke_reason = 'rotated'`): **كشف إعادة استخدام (Reuse Detection)** → إبطال كامل عائلة الجلسة `token_family_id` وتسجيل حدث أمني في `audit_logs` وإرجاع `401 TOKEN_REUSE_DETECTED`.
  - عند الصلاحية: إبطال السجل الحالي (`rotated`) وإنشاء سجل جديد في نفس العائلة وإصدار `accessToken` و`refreshToken` جديدَين.

#### 8) تسجيل الخروج (الجلسة الحالية أو جميع الجلسات)
- **`POST /api/v1/auth/logout`** — مصادق (`Bearer`)
- **المدخلات:** `{ "allSessions"?: false }`
- **قواعد العمل:** يبطل الجلسة الحالية، أو جميع جلسات المستخدم ويزيد `security_version` عند `allSessions: true`.

#### 9) عرض الجلسات النشطة وإبطال جلسة محددة
- **`GET /api/v1/auth/sessions`** — مصادق
- **`DELETE /api/v1/auth/sessions/:sessionId`** — مصادق (لصاحب الجلسة فقط)

#### 10) بيانات المستخدم الحالي
- **`GET /api/v1/auth/me`** — مصادق
- **الاستجابة `200`:** بيانات الحساب (دون `password_hash`) + الأدوار والصلاحيات الفعّالة + حالة 2FA + حالة التوثيق.

---

### 2.4 استعادة وتغيير كلمة المرور (Password Recovery)

#### 11) طلب استعادة كلمة المرور
- **`POST /api/v1/auth/password/forgot`** — عام (`FR-04`)
- **المدخلات:** `{ "channel": "email" | "phone", "target": "..." }`
- **قواعد العمل:** يُرسل الرمز **فقط** إذا كانت القناة موثَّقة مسبقًا (`email_verified_at` أو `phone_verified_at` ليس `NULL`)؛ الاستجابة دائمًا موحَّدة `200` لمنع تعداد الحسابات.

#### 12) تأكيد إعادة تعيين كلمة المرور
- **`POST /api/v1/auth/password/reset`** — عام (`FR-04`)
- **المدخلات:** `{ "channel": "email" | "phone", "target": "...", "token": "...", "newPassword": "..." }`
- **قواعد العمل:** تحديث `password_hash` بـ Argon2id + زيادة `security_version` + إبطال **جميع الجلسات النشطة** + تسجيل في `audit_logs`.

#### 13) تغيير كلمة المرور للمستخدم المسجل
- **`POST /api/v1/auth/password/change`** — مصادق
- **المدخلات:** `{ "currentPassword": "...", "newPassword": "..." }`

---

### 2.5 المصادقة الثنائية الاختيارية (2FA — FR-05)

- **`POST /api/v1/auth/2fa/setup`** — مصادق: يولّد سر TOTP جديدًا ويشفره بـ `AES-256-GCM` ويعيد `otpauthUrl` + `manualKey` (غير مفعّل بعد حتى التأكيد).
- **`POST /api/v1/auth/2fa/enable`** — مصادق: يتحقق من رمز `totpCode` من 6 أرقام، يفعّل `is_enabled = true`، ويُولّد **8 رموز استرداد** (تُعرض مرة واحدة وتُخزن مجزّأة) + يسجّل في `audit_logs`.
- **`POST /api/v1/auth/2fa/disable`** — مصادق: يشترط كلمة المرور الحالية + رمز `totpCode` أو `recoveryCode` لتعطيل 2FA + يسجّل في `audit_logs`.

---

### 2.6 دورة حياة الحساب (Account Lifecycle — FR-07)

- **`POST /api/v1/users/me/deactivate`** — مصادق: يتطلب كلمة المرور، يحوّل الحالة إلى `deactivated`، يبطل جميع الجلسات، يسجّل الطلب في `account_lifecycle_requests` والحدث في `audit_logs`.
- **`POST /api/v1/users/me/delete-request`** — مصادق: يتطلب كلمة المرور، يجدول الحذف النهائي بعد **14 يومًا** (`deletion_scheduled`) مع إمكانية التراجع بتسجيل الدخول.
- **`POST /api/v1/users/me/delete-cancel`** — مصادق: يلغي طلب الحذف المجدول ويعيد الحالة إلى `active`.
- **`POST /api/v1/admin/users/:userId/execute-anonymization`** — صلاحية `users:manage`: ينفّذ إزالة الهوية النهائية للحسابات التي انقضت مهلتها (أو يُشغَّل عبر مهمة خلفية يومية)، مع الاحتفاظ بسجل التدقيق.

---

### 2.7 إدارة الأدوار والصلاحيات وسجل التدقيق (RBAC & Audit — FR-25, FR-26, NFR-13)

- **`GET /api/v1/admin/roles`** — صلاحية `roles:assign:moderator` أو `roles:assign:admin`: يعرض الأدوار (`SUPER_ADMIN`, `ADMIN`, `MODERATOR`) وصلاحياتها.
- **`GET /api/v1/admin/users`** — صلاحية `users:manage`: استعراض المستخدمين وأدوارهم وحالاتهم (مع بحث وترقيم).
- **`POST /api/v1/admin/users/:userId/roles`** — صلاحية `roles:assign:moderator` (لمنح `MODERATOR`) أو `roles:assign:admin` (لمنح `ADMIN` أو `SUPER_ADMIN` لمدير النظام الأعلى فقط): يسند دورًا لمستخدم ويسجل `before_data`/`after_data` في `audit_logs`.
- **`DELETE /api/v1/admin/users/:userId/roles/:roleCode`** — نفس شرط الصلاحية (مع منع سحب آخر `SUPER_ADMIN` في المنصة!) + تسجيل في `audit_logs`.
- **`GET /api/v1/admin/audit-logs`** — صلاحية `audit:logs:read`: قراءة فقط (Read-Only، لا توجد أي نقاط `PUT`/`PATCH`/`DELETE`) مع ترشيح حسب `action_code`, `actor_user_id`, `target_type`, والتاريخ وترقيم Cursor.

---

## 3. مواصفة الوحدة الثانية (Release R2): الملفات الشخصية، الخصوصية، الرسم الاجتماعي ومحرك ReBAC

> جميع نقاط R2 تتطلب `Authorization: Bearer <access_token>` وتمر عبر محرك `RebacService` (بوابة حالة الحساب + بوابة الحظر الثنائي + بوابة علاقات الخصوصية). عند وجود حظر في أي اتجاه أو حساب غير مرئي يُعاد دائمًا `404 USER_NOT_FOUND` لمنع كشف الحظر.

### 3.1 الملفات الشخصية وإعدادات الخصوصية
- **`GET /api/v1/profiles?q=&limit=20`** — استكشاف وبحث الأعضاء الظاهرين (يستبعد الذات والمحظورين في الاتجاهين والحسابات غير النشطة).
- **`GET /api/v1/profiles/:username`** — عرض ملف مستخدم مع إحصاءاته وعلاقته بالمشاهد ومصفوفة صلاحياته (`access`). **لا تُعاد أبدًا بيانات حساسة (`email`, `phoneE164`, `birthDate`)** وفق `NFR-05`، ويُخفى `friendsCount` (`null`) عند تقييد قائمة الأصدقاء.
- **`PATCH /api/v1/profiles/me`** — تعديل `{ fullName?, bio?, accountVisibility?: 'public'|'private' }`. عند التحويل من `private` إلى `public` تُقبَل طلبات المتابعة المعلّقة تلقائيًا (`BR-SOC-05`).
- **`GET /api/v1/privacy`** / **`PATCH /api/v1/privacy`** — قراءة وتعديل إعدادات الخصوصية الخمسة (`whoCanSendFriendRequests`, `whoCanMessage`, `whoCanSeeFriendsList`, `defaultPostAudience`, `showOnlinePresence`).

### 3.2 الصداقة المتبادلة وطلبات الصداقة (`BR-SOC-02/03/04`)
- **`POST /api/v1/friends/requests`** — `{ targetUserId }`: يطبق سياسة المستلم (`everyone` / `friends_of_friends` عبر الأصدقاء المشتركين / `no_one`) وحد 30 طلبًا/ساعة وسقف 5000 صديق؛ إذا وُجد طلب وارد مقابل من المستلم يُقبل تلقائيًا (`autoAccepted: true`).
- **`GET /api/v1/friends/requests?direction=incoming|outgoing`** — استعراض طلبات الصداقة المعلّقة.
- **`POST /api/v1/friends/requests/:requestId/accept`** — يقبل الطلب ذريًا، ينشئ سجل صداقة قياسيًا (`user_one_id < user_two_id`) ومتابعتين متبادلتين بمصدر `origin = 'friendship'` (مع الحفاظ على `origin = 'manual'` إن وُجدت متابعة يدوية سابقة).
- **`POST /api/v1/friends/requests/:requestId/reject`** — رفض طلب وارد (مسموح للحساب المقيّد كإجراء أمان).
- **`DELETE /api/v1/friends/requests/:requestId`** — إلغاء طلب صادر.
- **`DELETE /api/v1/friends/:userId`** — إنهاء الصداقة: يحذف الصداقة والمتابعات ذات `origin = 'friendship'` ويُبقي المتابعة اليدوية `origin = 'manual'`.
- **`GET /api/v1/profiles/:username/friends?cursor=`** — قائمة الأصدقاء بترقيم Cursor، محمية بـ `whoCanSeeFriendsList` (`public`/`friends`/`only_me`) وتستبعد أي مستخدم محظور بينه وبين المشاهد.

### 3.3 المتابعة وطلبات الحساب الخاص (`BR-SOC-05`)
- **`POST /api/v1/follows/:userId`** — متابعة فورية (`active`) للحساب العام، ومعلقة (`pending`) للحساب الخاص (حد 100 متابعة/ساعة).
- **`DELETE /api/v1/follows/:userId`** — إلغاء المتابعة أو إلغاء طلب المتابعة المعلّق.
- **`DELETE /api/v1/follows/followers/:userId`** — إزالة متابع من قائمة متابعيك.
- **`GET /api/v1/follows/requests`** — استعراض طلبات المتابعة المعلّقة لحسابك الخاص.
- **`POST /api/v1/follows/requests/:userId/accept`** / **`reject`** — قبول أو رفض طلب متابعة لحساب خاص.
- **`GET /api/v1/profiles/:username/followers?cursor=`** و**`/following?cursor=`** — قوائم المتابعين والمتابَعين بترقيم Cursor؛ محجوبة (`403 CONNECTIONS_PRIVATE`) للحساب الخاص عن غير الأصدقاء/المتابعين المقبولين.

### 3.4 الحظر الثنائي (`BR-SOC-06`)
- **`POST /api/v1/blocks/:userId`** — يحظر المستخدم ذريًا، ويحذف الصداقة والمتابعات والطلبات المعلّقة في الاتجاهين فورًا.
- **`DELETE /api/v1/blocks/:userId`** — فك الحظر (دون إعادة الروابط السابقة).
- **`GET /api/v1/blocks`** — عرض قائمة المستخدمين الذين حظرتهم.

---

## 4. مواصفة الوحدة الثالثة (Release R3): الوسائط، المنشورات، التعليقات المتداخلة، التفاعلات، المشاركة، والموجز

> جميع نقاط R3 تتطلب `Authorization: Bearer <access_token>` وتمر عبر `RebacService.canViewPost` / `postVisibilitySql`. يُحظر تسريب المنشورات أو الوسائط الخاصة، ويُعاد `404` للمنشور أو الملف المحجوب/المحظور.

### 4.1 خط الوسائط الآمن (`BR-CNT-04`, `NFR-07`)
- **`POST /api/v1/media/upload`** (`multipart/form-data`, الحقل `file` + حقل اختياري `durationSeconds` للفيديو):
  - فحص **Magic Bytes** الحقيقي (JPEG, PNG, WebP, MP4, WebM فقط؛ رفض أي ملف مزيف).
  - تجريد تلقائي لبيانات **EXIF/GPS/XMP/COM** من الصور على مستوى البايت (`exifStripped: true`).
  - حدود صارمة: 10 MB للصور، 50 MB و180 ثانية (3 دقائق) للفيديو.
- **`GET /api/v1/media/:mediaId`** — بث الملف الثنائي **بعد التحقق من ReBAC** (المالك أو مشاهد مخوَّل برؤية منشور منشور يحوي الوسيط فقط) مع ترويسة `X-Content-Type-Options: nosniff`.

### 4.2 المنشورات والمشاركة وسجل التعديلات (`BR-CNT-01..06`, `BR-CNT-09`)
- **`POST /api/v1/posts`** — `{ bodyText?, audience?, mediaAssetIds?, sharedPostId? }`:
  - يتحقق من ملكية جميع `mediaAssetIds` المرفقة (`403 MEDIA_OWNERSHIP_REQUIRED`).
  - يضبط الجمهور الافتراضي من `user_privacy_settings.default_post_audience` عند عدم إرساله.
  - عند المشاركة (`sharedPostId`): يمنع مشاركة منشورات `only_me` أو `friends` أو الحسابات الخاصة (`403 POST_NOT_SHAREABLE`)، ويحسب `body_normalized_ar` للبحث العربي، ويزيد `shares_count` ذريًا.
- **`GET /api/v1/posts/:postId`** — يعيد المنشور مكتمل البيانات (المؤلف، الوسائط، تفصيل التفاعلات، تفاعل المشاهد، والمنشور المُشارَك مُرشَّحًا عبر `ReBAC`؛ يعيد `{ unavailable: true }` إذا حُجب الأصل أو حُظر المشاهد دون تسريب النص).
- **`PATCH /api/v1/posts/:postId`** — تعديل النص/الجمهور للمؤلف فقط؛ يحفظ النص السابق في `post_revisions` ويضبط `is_edited = true`.
- **`GET /api/v1/posts/:postId/revisions`** — للمؤلف أو المشرفين (`moderation:reports:read`) فقط.
- **`DELETE /api/v1/posts/:postId`** — حذف ناعم (`deleted_by_author` — مسموح كإجراء `safety` حتى للحساب المقيّد) مع خفض `shares_count` عند الاقتضاء.

### 4.3 الموجز والملف الزمني (`FR-16`, `NFR-07`)
- **`GET /api/v1/feed?cursor=&limit=20`** — الموجز الزمني العكسي (`strategy: chronological`) لمنشورات الذات + الأصدقاء + المتابَعين النشطين، مُرشَّحًا بالكامل في SQL وفق الجمهور والحساب الخاص والحظر الثنائي.
- **`GET /api/v1/profiles/:username/posts?cursor=&limit=20`** — منشورات ملف مستخدم بترقيم Cursor وفق قواعد `ReBAC`.

### 4.4 التعليقات المتداخلة والتفاعلات (`BR-CNT-07`, `BR-CNT-08`)
- **`POST /api/v1/posts/:postId/comments`** — `{ commentText, parentCommentId? }`: يدعم عمق مستويين فقط (المستوى الثالث يُرفض بـ `409 COMMENT_NESTING_LIMIT`) مع حد 60 تعليقًا/ساعة.
- **`GET /api/v1/posts/:postId/comments`** — شجرة التعليقات والردود مُرشَّحة بالحظر الثنائي.
- **`DELETE /api/v1/comments/:commentId`** — متاح لكاتب التعليق أو صاحب المنشور، ويحذف الردود التابعة بدقة مع تحديث `comments_count`.
- **`PUT /api/v1/reactions`** — `{ targetType: 'post'|'comment', targetId, reactionType: 'like'|'love'|'haha'|'wow'|'sad'|'angry' }`: إضافة أو تبديل نوع أو إلغاء تفاعل (Toggle) ذريًا.

---

## 5. مواصفة الوحدة الرابعة (Release R4): المجموعات، الصفحات، البحث العربي الموحّد، الرائج، والإشعارات

> جميع نقاط R4 تتطلب `Authorization: Bearer <access_token>`. أدوار المجموعات والصفحات معزولة كليًا عن أدوار المنصة (`RBAC`) ولا تمنح أي صلاحية إدارية خارج موردها (`BR-GRP-01`, `BR-PAG-01`).

### 5.1 المجموعات وإدارة العضوية (`BR-GRP-01..04`)
- **`POST /api/v1/groups`** — `{ name, description?, privacyType: 'public'|'private', requirePostApproval?: boolean }`: ينشئ المجموعة ذريًا ويُعيّن المنشئ `admin` ويضبط `name_normalized_ar` للبحث العربي.
- **`GET /api/v1/groups?q=`** — استعراض وبحث المجموعات النشطة بالتطبيع العربي مع حالة عضوية المشاهد ودوره.
- **`GET /api/v1/groups/:groupId`** — تفاصيل المجموعة وعدد أعضائها وحالة المشاهد.
- **`POST /api/v1/groups/:groupId/join`** — انضمام فوري (`active`) للمجموعة العامة، وطلب معلّق (`pending`) للمجموعة الخاصة؛ يمنع المحظورين (`403 GROUP_MEMBER_BANNED`).
- **`POST /api/v1/groups/:groupId/leave`** — مغادرة المجموعة أو إلغاء طلب الانضمام؛ يمنع آخر مدير نشط من المغادرة قبل تعيين بديل (`409 LAST_GROUP_ADMIN_PROTECTED`).
- **`GET /api/v1/groups/:groupId/members?status=active|pending`** — استعراض الأعضاء (تُحجب القائمة في المجموعة الخاصة عن غير الأعضاء `403 GROUP_PRIVATE_MEMBERS_ONLY`؛ وقائمة `pending` محصورة بـ `admin`/`moderator`).
- **`POST /api/v1/groups/:groupId/requests/:userId/approve`** / **`reject`** — قرار مشرف/مدير المجموعة على طلب الانضمام (يرسل إشعار `group_join_approved` تلقائيًا عند القبول).
- **`PATCH /api/v1/groups/:groupId/members/:userId/role`** — `{ memberRole: 'member'|'moderator'|'admin' }`: لمدير المجموعة فقط مع حماية آخر مدير من تخفيض الرتبة (`409 LAST_GROUP_ADMIN_PROTECTED`).
- **`POST /api/v1/groups/:groupId/posts`** — `{ bodyText, mediaAssetIds? }`: للأعضاء النشطين فقط؛ يضع منشور العضو العادي في حالة `pending_group_approval` عند تفعيل `requirePostApproval`.
- **`GET /api/v1/groups/:groupId/posts`** — محجوب في المجموعة الخاصة عن غير الأعضاء؛ يظهر المنشور المعلّق لمديري ومشرفي المجموعة فقط.
- **`POST /api/v1/groups/:groupId/posts/:postId/approve`** — اعتماد ونشر منشور معلّق بواسطة `admin`/`moderator` المجموعة.

### 5.2 الصفحات العامة وفريق الإدارة (`BR-PAG-01..03`)
- **`POST /api/v1/pages`** — `{ pageName, slug, category?, description? }`: ينشئ الصفحة بـ `slug` فريد ويُعيّن المنشئ `owner`.
- **`GET /api/v1/pages?q=`** — دليل وبحث الصفحات النشطة بالتطبيع العربي.
- **`GET /api/v1/pages/:slug`** — عرض الصفحة مع عدد المتابعين وهل المشاهد يتابعها ودوره الإداري إن وُجد.
- **`POST /api/v1/pages/:pageId/follow`** / **`DELETE /api/v1/pages/:pageId/follow`** — متابعة أو إلغاء متابعة الصفحة وتحديث `followers_count` ذريًا.
- **`POST /api/v1/pages/:pageId/admins`** — `{ userId, adminRole: 'owner'|'editor'|'moderator' }`: لمالك الصفحة (`owner`) فقط.
- **`DELETE /api/v1/pages/:pageId/admins/:userId`** — إزالة مدير صفحة بواسطة `owner` مع حماية آخر مالك (`409 LAST_PAGE_OWNER_PROTECTED`).
- **`POST /api/v1/pages/:pageId/posts`** — النشر باسم الصفحة متاح لـ `owner` و`editor` فقط (يرفض `moderator` بـ `403 PAGE_ADMIN_FORBIDDEN`) مع حفظ `author_user_id` داخليًا للتدقيق.
- **`GET /api/v1/pages/:pageId/posts`** — استعراض منشورات الصفحة العامة منسوبة لاسم الصفحة.

### 5.3 البحث العربي الموحَّد والرائج المقاوم للتلاعب (`FR-17`, `FR-18`, `BR-SRC-01`, `BR-TRD-01`)
- **`GET /api/v1/search?q=&type=all|users|posts|groups|pages`** — يطبّع الاستعلام العربي (`أ/إ/آ→ا`, `ة→ه`, `ى→ي`, إزالة التشكيل) ويعيد `normalizedQuery` ونتائج `users`, `posts`, `groups`, `pages` مُرشَّحة بصلاحيات `ReBAC` والحظر الثنائي.
- **`GET /api/v1/trending?limit=15`** — يعيد المنشورات العامة المنشورة خلال آخر 7 أيام مرتّبة حصريًا بعدد **الحسابات النشطة الموثّقة الفريدة** المتفاعلة (`uniqueAccountsScore` عبر التفاعلات + التعليقات + المشاركات) لمنع التلاعب بحساب واحد أو حسابات غير موثّقة.

### 5.4 الإشعارات متعددة القنوات وتفضيلات الدفع وأجهزة FCM (`FR-19`, `FR-20`, `BR-NTF-01..03`)
- **`GET /api/v1/notifications?cursor=&limit=20`** — صندوق إشعارات `in_app` بترقيم Cursor مع `meta.unreadCount`؛ يخفي تلقائيًا إشعارات المستخدمين المحظورين دون إخفاء التنبيهات الأمنية/الإشرافية الإلزامية.
- **`POST /api/v1/notifications/:notificationId/read`** — تعليم إشعار كمقروء.
- **`POST /api/v1/notifications/read-all`** — تعليم جميع إشعارات المستخدم كمقروءة.
- **`GET /api/v1/notifications/preferences`** / **`PATCH /api/v1/notifications/preferences`** — قراءة وتحديث تفضيلات القنوات (`pushEnabled`, `emailEnabled`, `friendRequestsPush`, `commentsPush`, `reactionsPush`, `groupsPush`)؛ **الإشعارات الإلزامية (`isMandatory: true`) لا يمكن كتمها (`BR-NTF-02`)**.
- **`POST /api/v1/devices`** — `{ token, platform: 'android'|'web' }`: تسجيل رمز جهاز Firebase (FCM) لاستقبال إشعارات الدفع.
- **`DELETE /api/v1/devices/:token`** — تعطيل رمز جهاز FCM عند تسجيل الخروج أو إلغاء الإشعارات.

---

### 5.5 مركز الصفحة الرئيسية التفاعلي (`Social Hub` — ترحيل `005`: القصص، المحفوظات، الفعاليات، الرسائل، ووسوم المنشور)
- **القصص اليومية (24 ساعة):**
  - `POST /api/v1/stories` — `{ caption?, mediaAssetId?, bgGradient? }`: إنشاء قصة تنتهي تلقائيًا بعد 24 ساعة.
  - `GET /api/v1/stories` — القصص النشطة المرئية مع استبعاد المحظورين وحالة المشاهدة.
  - `POST /api/v1/stories/:storyId/view` — تسجيل مشاهدة فريدة لكل مستخدم.
  - `DELETE /api/v1/stories/:storyId` — حذف القصة بواسطة صاحبها.
- **المحفوظات (`Bookmarks`):**
  - `POST /api/v1/posts/:postId/save` / `DELETE /api/v1/posts/:postId/save` — حفظ أو إزالة منشور من المحفوظات (بعد التحقق من `ReBAC`).
  - `GET /api/v1/saved-posts` — استعراض المنشورات المحفوظة بترشيح `ReBAC` كامل مع `isSaved: true`.
- **الفعاليات والمناسبات (`Events & Occasions`):**
  - `POST /api/v1/events` — `{ title, description?, locationText, startsAt, category: 'event'|'occasion'|'community', coverMediaId? }`.
  - `GET /api/v1/events?category=` — قائمة الفعاليات القادمة مع حالة استجابة المشاهد (`viewerRsvp`) وعدد المشاركين.
  - `POST /api/v1/events/:eventId/rsvp` — `{ status: 'going'|'interested'|'none' }`: تحديث حالة الحضور والعداد ذريًا.
- **الرسائل المباشرة (`Direct Messages`):**
  - `GET /api/v1/messages/conversations` — قائمة المحادثات مع `meta.unreadCount` الإجمالي وتطبيق الحظر الثنائي.
  - `GET /api/v1/messages/:peerUserId` — سجل المحادثة مع تصفير غير المقروء تلقائيًا.
  - `POST /api/v1/messages/:peerUserId` — `{ bodyText }`: إرسال رسالة مع التحقق من `whoCanMessage` والحظر الثنائي وإرسال إشعار فوري.
- **وسوم المنشور الطوعية:** دعم `feelingTag` و`locationTag` (نص طوعي بلا GPS) و`isLiveAnnouncement` في `POST /api/v1/posts`.

---

## 6. خريطة واجهات الإصدارات اللاحقة (R5–R6 Roadmap)
- **R5 (الإشراف والحوكمة):** `/api/v1/community-rules`, `/api/v1/reports`, `/api/v1/moderation/queue`, `/api/v1/moderation/actions`, `/api/v1/appeals`, `/api/v1/admin/banned-words`.
- **R6 (التوسع الإنتاجي):** `/api/v1/conversations`, `/api/v1/stories`, `/api/v1/insights/*`, `/api/v1/ads/*`, `/api/v1/monetization/*`, وبوابة `WS /realtime`.
