# هندسة قاعدة البيانات المركزية لمنصة يمنا (YAMNA — Database Design)

> **الإصدار:** 1.0  
> **آخر تحديث:** 2026-11-19  
> **المحرك المرجعي:** PostgreSQL 16+ (يُشغَّل إنتاجيًا عبر `pg` ومحليًا/في الاختبارات عبر `PGlite` بنفس لغة SQL والقيود والـ Triggers 100%).

---

## 1. معايير هندسة قاعدة البيانات المعتمدة

1. **المفاتيح الأساسية:** `BIGINT GENERATED ALWAYS AS IDENTITY` لجميع الجداول القابلة للنمو (مقاوم لاستنفاد `INT4` وسريع الفهرسة).
2. **الأوقات:** `TIMESTAMPTZ NOT NULL DEFAULT NOW()` بتوقيت UTC لحقول الإنشاء والتحديث. لا تُدمج حقول وقت مختلفة الدلالة في تعريف واحد ولا يُسمح بـ `NULL` لحقل `created_at`.
3. **الحماية على مستوى القاعدة (Defense in Depth):**
   - قيود `CHECK` لكل القيم المسموحة، العمر ≥ 18، منع العلاقات الذاتية، حصرية سياق المنشور، وتوازن القيود المالية.
   - فهارس فريدة جزئية (`Partial Unique Indexes`) لمنع الطلبات المعلقة المكررة والرموز النشطة المكررة.
   - `Trigger` صريح على جدول `audit_logs` و`ledger_entries` يمنع `UPDATE` و`DELETE` تمامًا (Append-Only).
4. **سياسة الحذف والاسترجاع (`ON DELETE` & Anonymization):**
   - لا يُنفَّذ حذف فيزيائي (`HARD DELETE`) لحساب المستخدم بعد وجود محتوى أو سجل تدقيق، لحماية سلامة المفاتيح الأجنبية والالتزام بـ `NFR-13` (الاحتفاظ بسجل التدقيق 180 يومًا على الأقل).
   - عند تنفيذ الحذف النهائي (`FR-07` بعد فترة سماح 14 يومًا)، تُمحى البيانات الشخصية (PII: الاسم، البريد، الهاتف، كلمة المرور، تاريخ الميلاد، الصورة، النبذة) وتُستبدل بقيم مجهولة (`deleted_user_<id>`) مع ضبط `account_status = 'deleted_anonymized'` وإبطال جميع الجلسات والرموز، وإخفاء المحتوى الشخصي.
   - تُحذف العلاقات المتطايرة (`friendships`, `follows`, `friend_requests`, `device_tokens`, `user_sessions`) فيزيائيًا أو تُبطَل فورًا.
5. **المعاملات (Transactions):** كل عملية متعددة الجداول (التسجيل+التحقق+الدور، قبول الصداقة+المتابعة المزدوجة، الحظر+إلغاء الروابط، قرار الإشراف+التدقيق+الإشعار، القيد المالي المزدوج) تُنفَّذ داخل معاملة ذرية `BEGIN ... COMMIT`.

---

## 2. مخطط جداول الإصدار R1: النواة الأمنية، الهوية، الصلاحيات، والتدقيق (11 جدولًا)

### 2.1 `users` (المستخدمون والهوية)
| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `id` | `BIGINT` | `PK IDENTITY` | المعرف الفريد |
| `full_name` | `VARCHAR(150)` | `NOT NULL` | الاسم الكامل |
| `username` | `VARCHAR(50)` | `NOT NULL` | اسم المستخدم (فريد غير حساس لحالة الأحرف عبر `LOWER(username)`) |
| `email` | `VARCHAR(255)` | `NULL` (فريد عند الوجود) | البريد الإلكتروني المُطبَّع (يُمسح عند إزالة الهوية) |
| `phone_e164` | `VARCHAR(20)` | `NULL` (فريد عند الوجود) | رقم الهاتف بصيغة E.164 (اختياري وفق وضع التحقق، فريد عند الوجود) |
| `password_hash` | `VARCHAR(255)` | `NOT NULL` | تجزئة Argon2id |
| `birth_date` | `DATE` | `NULL` (إلزامي قبل الحذف، `CHECK` عمر ≥ 18 عند الإنشاء) | تاريخ الميلاد |
| `gender` | `VARCHAR(20)` | `NULL CHECK (gender IN ('male','female','unspecified'))` | اختياري التزامًا بتقليل البيانات |
| `bio` | `VARCHAR(300)` | `NULL` | نبذة شخصية |
| `avatar_media_id` | `BIGINT` | `NULL` | مرجع للصورة الشخصية |
| `cover_media_id` | `BIGINT` | `NULL` | مرجع لصورة الغلاف |
| `preferred_language` | `VARCHAR(5)` | `NOT NULL DEFAULT 'ar' CHECK IN ('ar','en')` | لغة الواجهة |
| `phone_verified_at` | `TIMESTAMPTZ` | `NULL` | وقت توثيق الهاتف |
| `email_verified_at` | `TIMESTAMPTZ` | `NULL` | وقت توثيق البريد |
| `account_visibility` | `VARCHAR(10)` | `NOT NULL DEFAULT 'public' CHECK IN ('public','private')` | خصوصية الحساب |
| `account_status` | `VARCHAR(25)` | `NOT NULL DEFAULT 'pending_verification' CHECK IN ('pending_verification','active','deactivated','restricted','suspended','deletion_scheduled','deleted_anonymized')` | حالة الحساب التشغيلية (مُصحَّحة من تناقض الوثيقة!) |
| `restricted_until` | `TIMESTAMPTZ` | `NULL` | تاريخ انتهاء التقييد المؤقت (أو محفوظ قبل التعليق أثناء الاعتراض) |
| `security_version` | `INTEGER` | `NOT NULL DEFAULT 1` | يزداد عند تغيير كلمة المرور أو الإيقاف لإبطال كل Access Tokens فورًا |
| `accepted_rules_version` | `VARCHAR(20)` | `NOT NULL DEFAULT '1.0'` | إصدار قواعد المجتمع الذي وافق عليه المستخدم |
| `last_login_at` | `TIMESTAMPTZ` | `NULL` | وقت آخر دخول ناجح |
| `anonymized_at` | `TIMESTAMPTZ` | `NULL` | وقت إزالة الهوية النهائية |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت الإنشاء |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت آخر تحديث |

**الفهارس الفريدة الجزئية:**
- `UNIQUE (LOWER(username))`
- `UNIQUE (LOWER(email)) WHERE email IS NOT NULL`
- `UNIQUE (phone_e164) WHERE phone_e164 IS NOT NULL`

### 2.2 `user_sessions` (الجلسات وتدوير رموز التحديث — معالجة فجوة الوثيقة)
| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `id` | `BIGINT` | `PK IDENTITY` | معرف الجلسة |
| `user_id` | `BIGINT` | `FK -> users(id) ON DELETE CASCADE NOT NULL` | صاحب الجلسة |
| `token_family_id` | `UUID` | `NOT NULL` | معرّف عائلة التدوير لكشف إعادة استخدام الرمز المسروق |
| `refresh_token_hash` | `VARCHAR(128)` | `UNIQUE NOT NULL` | ناتج `HMAC-SHA256` لرمز التحديث |
| `replaced_by_session_id` | `BIGINT` | `FK -> user_sessions(id) NULL` | يشير للجلسة الأحدث بعد التدوير |
| `user_agent` | `VARCHAR(300)` | `NULL` | معلومات الجهاز/المتصفح |
| `ip_address` | `INET` | `NULL` | عنوان IP عند الإنشاء |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | وقت الانتهاء (30 يومًا) |
| `revoked_at` | `TIMESTAMPTZ` | `NULL` | وقت الإبطال |
| `revoke_reason` | `VARCHAR(50)` | `NULL` | سبب الإبطال (`rotated`, `logout`, `reuse_detected`, `password_change`, `suspended`) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت الإنشاء |

### 2.3 `verification_tokens` (رموز تحقق الهاتف OTP والبريد واستعادة كلمة المرور — موحّد ومحكم)
> *قرار تصميمي:* توحيد تحقق الهاتف (`phone_otp`) وتفعيل البريد (`email_verify`) واستعادة كلمة المرور (`password_reset`) في جدول واحد محكوم بقيود موحدة بدل غياب جدولي البريد والاستعادة في الوثيقة.

| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `id` | `BIGINT` | `PK IDENTITY` | المعرف |
| `user_id` | `BIGINT` | `FK -> users(id) ON DELETE CASCADE NOT NULL` | المستخدم |
| `purpose` | `VARCHAR(30)` | `NOT NULL CHECK IN ('phone_otp','email_verify','password_reset')` | الغرض |
| `channel_target` | `VARCHAR(255)` | `NOT NULL` | رقم الهاتف أو البريد المستهدف |
| `token_hash` | `VARCHAR(128)` | `NOT NULL` | ناتج `HMAC-SHA256` بمفتاح خارج القاعدة |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | 5 دقائق للـ OTP، 30 دقيقة للروابط |
| `used_at` | `TIMESTAMPTZ` | `NULL` | وقت الاستخدام |
| `invalidated_at` | `TIMESTAMPTZ` | `NULL` | يُضبط عند إصدار رمز أحدث (`NFR-01`) |
| `attempts` | `SMALLINT` | `NOT NULL DEFAULT 0 CHECK (attempts >= 0)` | عدد محاولات الإدخال الفاشلة |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت الإصدار |

### 2.4 `two_factor_settings` و`two_factor_recovery_codes` (المصادقة الثنائية الاختيارية)
- `two_factor_settings`: `user_id (PK, FK)`, `is_enabled (BOOLEAN DEFAULT FALSE)`, `method (VARCHAR(30) DEFAULT 'totp')`, `secret_encrypted (TEXT)`, `secret_iv (VARCHAR(64))`, `secret_tag (VARCHAR(64))`, `enabled_at`, `updated_at`.
- `two_factor_recovery_codes`: `id (PK)`, `user_id (FK)`, `code_hash (VARCHAR(128))`, `used_at (TIMESTAMPTZ NULL)`, `created_at`.

### 2.5 `account_lifecycle_requests` (طلبات التعطيل والحذف النهائي)
| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `id` | `BIGINT` | `PK IDENTITY` | المعرف |
| `user_id` | `BIGINT` | `FK -> users(id) NOT NULL` | صاحب الحساب |
| `request_type` | `VARCHAR(25)` | `NOT NULL CHECK IN ('deactivate','reactivate','permanent_delete')` | نوع الطلب |
| `request_status` | `VARCHAR(25)` | `NOT NULL DEFAULT 'pending' CHECK IN ('pending','cancelled','completed')` | حالة التنفيذ |
| `scheduled_for` | `TIMESTAMPTZ` | `NULL` | تاريخ التنفيذ الفعلي (بعد 14 يومًا للحذف النهائي) |
| `requested_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت الطلب |
| `processed_at` | `TIMESTAMPTZ` | `NULL` | وقت التنفيذ/الإلغاء |

### 2.6 `auth_rate_limits` (تتبع محاولات الدخول وOTP — مضمون الثبات مع أو بدون Redis)
| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `bucket_key` | `VARCHAR(255)` | `PK` | مفتاح الحد (مثل `login:user@x:1.2.3.4` أو `otp_req:+967...`) |
| `failed_count` | `INTEGER` | `NOT NULL DEFAULT 0` | عدد المحاولات في النافذة |
| `escalation_level` | `SMALLINT` | `NOT NULL DEFAULT 0` | مستوى التضاعف (`15m * 2^level`) |
| `window_started_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | بداية النافذة |
| `locked_until` | `TIMESTAMPTZ` | `NULL` | وقت فك القفل المؤقت |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | آخر تحديث |

### 2.7 منظومة RBAC على مستوى المنصة (4 جداول)
- `roles`: `id (PK)`, `code (VARCHAR(40) UNIQUE NOT NULL CHECK IN ('SUPER_ADMIN','ADMIN','MODERATOR'))`, `name_ar`, `name_en`, `description`, `created_at`, `updated_at`.
- `permissions`: `id (PK)`, `code (VARCHAR(80) UNIQUE NOT NULL)`, `name_ar`, `name_en`, `description`.
- `role_permissions`: `role_id (PK, FK)`, `permission_id (PK, FK)`, `created_at`.
- `user_roles`: `id (PK)`, `user_id (FK NOT NULL)`, `role_id (FK NOT NULL)`, `assigned_by (FK NULL)`, `assigned_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`, `UNIQUE(user_id, role_id)`.

### 2.8 `audit_logs` (سجل التدقيق الإداري غير القابل للتعديل — Append-Only)
| الحقل | النوع | القيود | الوصف |
|---|---|---|---|
| `id` | `BIGINT` | `PK IDENTITY` | المعرف |
| `actor_user_id` | `BIGINT` | `FK -> users(id) NULL` | الفاعل (`NULL` للنظام الآلي) |
| `actor_role_snapshot` | `VARCHAR(40)` | `NULL` | الدور الذي نُفذت به العملية (`NFR-13`) |
| `action_code` | `VARCHAR(80)` | `NOT NULL` | رمز العملية (مثل `ROLE_ASSIGNED`, `MOD_ACTION_CREATED`) |
| `target_type` | `VARCHAR(40)` | `NULL` | نوع الهدف |
| `target_id` | `BIGINT` | `NULL` | معرف الهدف |
| `rule_code` | `VARCHAR(50)` | `NULL` | رمز قاعدة المجتمع المخالَفة إن وجدت (`NFR-13`) |
| `reason` | `TEXT` | `NULL` | السبب الموثّق |
| `before_data` | `JSONB` | `NULL` | الحالة قبل التعديل |
| `after_data` | `JSONB` | `NULL` | الحالة بعد التعديل |
| `ip_address` | `INET` | `NULL` | مصدر الطلب |
| `request_id` | `VARCHAR(64)` | `NULL` | معرّف تتبع الطلب |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | وقت التنفيذ |

> **حماية إلزامية (PostgreSQL Trigger):** `BEFORE UPDATE OR DELETE ON audit_logs` يرمي خطأ `RAISE EXCEPTION 'audit_logs is append-only and immutable'`.

---

## 3. مخطط جداول الإصدار R2: الخصوصية والرسم الاجتماعي (5 جداول)

1. **`user_privacy_settings`**: `user_id (PK, FK)`, `who_can_send_friend_requests ('everyone'|'friends_of_friends'|'no_one')`, `who_can_message ('everyone'|'friends_only'|'message_requests')`, `who_can_see_friends_list ('public'|'friends'|'only_me')`, `default_post_audience ('public'|'followers'|'friends'|'only_me')`, `show_online_presence (BOOLEAN DEFAULT FALSE)`, `updated_at`.
2. **`friend_requests`**: `id`, `sender_user_id (FK)`, `receiver_user_id (FK)`, `status ('pending'|'accepted'|'rejected'|'cancelled')`, `created_at`, `responded_at`.
   - القيود: `CHECK (sender_user_id <> receiver_user_id)`، وفهرس فريد جزئي على `(LEAST(sender_user_id, receiver_user_id), GREATEST(sender_user_id, receiver_user_id)) WHERE status = 'pending'`.
3. **`friendships`**: `id`, `user_one_id (FK)`, `user_two_id (FK)`, `source_request_id (FK NULL)`, `created_at`.
   - القيود: `CHECK (user_one_id < user_two_id)`، و`UNIQUE(user_one_id, user_two_id)`.
4. **`follows`**: `id`, `follower_user_id (FK)`, `followed_user_id (FK)`, `status ('pending'|'active')`, `origin ('manual'|'friendship')`, `created_at`, `responded_at`.
   - القيود: `CHECK (follower_user_id <> followed_user_id)`، و`UNIQUE(follower_user_id, followed_user_id)`.
5. **`blocks`**: `id`, `blocker_user_id (FK)`, `blocked_user_id (FK)`, `created_at`.
   - القيود: `CHECK (blocker_user_id <> blocked_user_id)`، و`UNIQUE(blocker_user_id, blocked_user_id)`.

---

## 4. مخطط جداول الإصدار R3: المحتوى والوسائط والتفاعلات (6 جداول)

1. **`media_assets`**: `id`, `owner_user_id (FK)`, `storage_key (TEXT UNIQUE)`, `media_type ('image'|'video')`, `mime_type`, `file_size_bytes`, `width`, `height`, `duration_seconds (CHECK <= 180)`, `exif_stripped (BOOLEAN)`, `processing_status ('uploaded'|'ready'|'failed')`, `created_at`.
2. **`posts`**: `id`, `author_user_id (FK)`, `group_id (FK NULL)`, `page_id (FK NULL)`, `shared_post_id (FK NULL)`, `body_text`, `body_normalized_ar (TEXT للبحث العربي)`, `post_type ('text'|'media'|'share')`, `audience ('public'|'followers'|'friends'|'only_me')`, `status ('published'|'pending_group_approval'|'pending_moderation'|'hidden_by_moderation'|'deleted_by_author'|'deleted_by_moderation')`, `is_edited (BOOLEAN DEFAULT FALSE)`, `comments_count`, `reactions_count`, `shares_count`, `created_at`, `updated_at`.
   - القيود: `CHECK (NOT (group_id IS NOT NULL AND page_id IS NOT NULL))`، و`CHECK (body_text IS NOT NULL OR shared_post_id IS NOT NULL OR post_type = 'media')`.
3. **`post_media`**: `id`, `post_id (FK)`, `media_asset_id (FK)`, `sort_order (SMALLINT DEFAULT 0)`, `UNIQUE(post_id, media_asset_id)`.
4. **`post_revisions`**: `id`, `post_id (FK)`, `previous_body_text`, `edited_at` (لحفظ سجل التعديلات لأغراض الإشراف).
5. **`comments`**: `id`, `post_id (FK)`, `user_id (FK)`, `parent_comment_id (FK NULL)`, `comment_text`, `status ('active'|'pending_moderation'|'hidden_by_moderation'|'deleted')`, `created_at`, `updated_at`.
6. **`reactions`**: `id`, `target_type ('post'|'comment')`, `target_id (BIGINT)`, `user_id (FK)`, `reaction_type ('like'|'love'|'haha'|'wow'|'sad'|'angry')`, `created_at`, `updated_at`.
   - القيد: `UNIQUE(user_id, target_type, target_id)`.

---

## 5. مخطط جداول الإصدار R4: المجموعات، الصفحات، البحث، والإشعارات (8 جداول)

1. **`groups`**: `id`, `created_by (FK)`, `name`, `name_normalized_ar`, `description`, `privacy_type ('public'|'private')`, `require_post_approval (BOOLEAN DEFAULT FALSE)`, `status ('active'|'archived'|'suspended')`, `members_count`, `created_at`, `updated_at`.
2. **`group_memberships`**: `id`, `group_id (FK)`, `user_id (FK)`, `membership_status ('pending'|'active'|'rejected'|'banned')`, `member_role ('member'|'moderator'|'admin')`, `requested_at (NOT NULL DEFAULT NOW())`, `decided_at`, `decided_by (FK NULL)`, `UNIQUE(group_id, user_id)`.
3. **`pages`**: `id`, `created_by (FK)`, `page_name`, `page_name_normalized_ar`, `slug (UNIQUE)`, `description`, `category`, `status ('active'|'suspended')`, `followers_count`, `created_at`, `updated_at`.
4. **`page_admins`**: `id`, `page_id (FK)`, `user_id (FK)`, `admin_role ('owner'|'editor'|'moderator')`, `assigned_by (FK NULL)`, `created_at`, `UNIQUE(page_id, user_id)`.
5. **`page_followers`**: `id`, `page_id (FK)`, `user_id (FK)`, `created_at`, `UNIQUE(page_id, user_id)`.
6. **`notifications`**: `id`, `user_id (FK)`, `actor_user_id (FK NULL)`, `notification_type`, `channel ('in_app'|'push'|'email')`, `is_mandatory (BOOLEAN DEFAULT FALSE)`, `payload_json (JSONB)`, `delivery_status ('pending'|'sent'|'failed')`, `read_at`, `created_at`.
7. **`notification_preferences`**: `user_id (PK, FK)`, `push_enabled`, `email_enabled`, `friend_requests_push`, `comments_push`, `reactions_push`, `groups_push`, `updated_at`.
8. **`device_tokens`**: `id`, `user_id (FK)`, `provider ('firebase')`, `device_platform ('android'|'web')`, `token (TEXT UNIQUE)`, `is_active (BOOLEAN DEFAULT TRUE)`, `created_at`, `updated_at`.

---

## 6. مخطط جداول الإصدار R5: الإشراف، القواعد المؤرخة، والاعتراضات (5 جداول)

1. **`community_rule_versions`**: `id`, `version (VARCHAR(20) UNIQUE)`, `title_ar`, `title_en`, `body_ar`, `body_en`, `published_at`, `effective_at (CHECK effective_at >= published_at + INTERVAL '7 days' أو استثناء الإصدار الأول)`, `created_by (FK)`.
2. **`banned_words`**: `id`, `term`, `term_normalized_ar (UNIQUE)`, `severity ('low'|'medium'|'high')`, `is_active`, `added_by (FK)`, `created_at`.
3. **`reports`**: `id`, `source ('user'|'system')`, `reporter_user_id (FK NULL — CHECK (source = 'system' OR reporter_user_id IS NOT NULL))`, `target_type ('post'|'comment'|'user'|'group'|'page'|'story'|'message'|'ad')`, `target_id (BIGINT)`, `reason_code`, `details`, `priority_score (SMALLINT DEFAULT 1)`, `status ('pending'|'in_review'|'resolved'|'dismissed')`, `created_at`.
4. **`moderation_actions`**: `id`, `report_id (FK NULL)`, `target_type`, `target_id`, `affected_user_id (FK NOT NULL)`, `moderator_user_id (FK NOT NULL)`, `detection_source ('human'|'hybrid_rule')`, `rule_code (VARCHAR(50) NOT NULL)`, `action_type ('warning'|'hide_content'|'delete_content'|'temp_restrict_24h'|'temp_restrict_7d'|'suspend_account')`, `decision ('upheld'|'dismissed'|'reversed')`, `reason (TEXT NOT NULL)`, `expires_at (TIMESTAMPTZ NULL)`, `paused_by_appeal_at (TIMESTAMPTZ NULL)`, `created_at`.
5. **`appeals`**: `id`, `moderation_action_id (FK UNIQUE NOT NULL)`, `appellant_user_id (FK NOT NULL)`, `appeal_text (TEXT NOT NULL)`, `status ('submitted'|'under_review'|'approved'|'rejected')`, `reviewer_user_id (FK NULL)`, `review_result (TEXT NULL)`, `deadline_at (TIMESTAMPTZ NOT NULL)`, `created_at`, `reviewed_at`.
   - **قاعدة الاستقلالية:** Trigger / Check يضمن أن `reviewer_user_id <> moderation_actions.moderator_user_id`.

---

## 7. مخطط جداول الإصدار R6: التنافسية الإنتاجية (13 جدولًا)

### 7.1 المراسلات الفورية (4 جداول)
- `conversations`: `id`, `conversation_type ('direct'|'group')`, `title`, `created_by (FK)`, `last_message_at`, `created_at`.
- `conversation_participants`: `id`, `conversation_id (FK)`, `user_id (FK)`, `role ('owner'|'member')`, `request_status ('accepted'|'pending_request'|'declined')`, `last_read_message_id`, `muted_until`, `joined_at`, `UNIQUE(conversation_id, user_id)`.
- `messages`: `id`, `conversation_id (FK)`, `sender_user_id (FK)`, `body_text`, `media_asset_id (FK NULL)`, `reply_to_message_id (FK NULL)`, `deleted_for_everyone_at`, `created_at`.
- `message_deletions`: `message_id (PK, FK)`, `user_id (PK, FK)`, `deleted_at` (الحذف لدى طرف واحد فقط).

### 7.2 القصص (2 جدولان)
- `stories`: `id`, `author_user_id (FK)`, `media_asset_id (FK)`, `caption`, `audience ('public'|'friends')`, `status ('active'|'archived'|'removed')`, `expires_at (NOT NULL)`, `created_at`.
- `story_views`: `story_id (PK, FK)`, `viewer_user_id (PK, FK)`, `viewed_at`.

### 7.3 الإحصائيات (2 جدولان)
- `analytics_events`: `id`, `event_type`, `target_type`, `target_id`, `actor_hash (VARCHAR(64) — مجهّل لحماية الخصوصية)`, `created_at`.
- `daily_metrics`: `id`, `metric_date (DATE)`, `entity_type ('page'|'post'|'platform')`, `entity_id (BIGINT)`, `impressions`, `unique_reach`, `engagements`, `new_followers`, `UNIQUE(metric_date, entity_type, entity_id)`.

### 7.4 الإعلانات السياقية والنظام المالي ذو القيد المزدوج (5 جداول)
- `ad_accounts`: `id`, `owner_user_id (FK)`, `page_id (FK NULL)`, `account_name`, `currency ('USD'|'YER')`, `status ('active'|'suspended')`, `created_at`.
- `ad_campaigns`: `id`, `ad_account_id (FK)`, `name`, `objective ('reach'|'engagement'|'page_follows')`, `daily_budget_minor (BIGINT CHECK > 0)`, `total_budget_minor (BIGINT CHECK >= daily_budget_minor)`, `spent_minor (BIGINT DEFAULT 0 CHECK <= total_budget_minor)`, `targeting_json (JSONB — سياقي فقط دون GPS)`, `review_status ('pending_review'|'approved'|'rejected')`, `status ('draft'|'active'|'paused'|'completed')`, `starts_at`, `ends_at`, `created_at`.
- `ledger_accounts`: `id`, `owner_type ('platform'|'ad_account'|'creator')`, `owner_id`, `account_code`, `currency`, `balance_minor (BIGINT NOT NULL DEFAULT 0)`, `updated_at`.
- `ledger_transactions`: `id`, `idempotency_key (VARCHAR(100) UNIQUE NOT NULL)`, `tx_type ('ad_topup'|'ad_spend'|'creator_earning'|'platform_fee'|'payout')`, `reference_type`, `reference_id`, `status ('posted'|'reversed')`, `created_at`.
- `ledger_entries`: `id`, `transaction_id (FK)`, `ledger_account_id (FK)`, `direction ('debit'|'credit')`, `amount_minor (BIGINT CHECK > 0)`, `created_at` (Append-Only عبر Trigger، مع ضمان `SUM(debit) = SUM(credit)` داخل المعاملة).

---

## 8. استراتيجية الفهارس للأداء (Indexing Strategy — NFR-06)

- **المصادقة والجلسات:** `idx_sessions_user_active (user_id, revoked_at, expires_at)`، و`idx_verif_user_purpose (user_id, purpose, created_at DESC)`.
- **الموجز الزمني:** `idx_posts_feed (status, created_at DESC, id DESC)`، و`idx_posts_author_created (author_user_id, created_at DESC)`، و`idx_posts_group_created (group_id, created_at DESC) WHERE group_id IS NOT NULL`.
- **الرسم الاجتماعي والحظر:** `idx_blocks_pair (blocker_user_id, blocked_user_id)` و`idx_blocks_reverse (blocked_user_id, blocker_user_id)` لضمان فحص الحظر الثنائي بزمن $O(\log n)$.
- **الإشعارات:** `idx_notifications_inbox (user_id, read_at, created_at DESC)`.
- **البحث العربي:** فهارس `GIN` على `to_tsvector('simple', body_normalized_ar)` و`pg_trgm` على أسماء المستخدمين والمجموعات والصفحات المطبّعة عربيًا.
- **الإشراف والتدقيق:** `idx_reports_queue (status, priority_score DESC, created_at ASC)`، و`idx_audit_target (target_type, target_id, created_at DESC)`.
