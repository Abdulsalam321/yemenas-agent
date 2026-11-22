-- ============================================================================
-- YAMNA Platform — Migration 001 (Release R1)
-- Scope: Identity, Authentication, Sessions (Rotation + Reuse Detection),
--        Verification Tokens (OTP / Email / Password Reset), 2FA (TOTP),
--        Account Lifecycle, Rate Limiting, Platform RBAC, Immutable Audit Log
-- Dialect: PostgreSQL 16+
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  full_name VARCHAR(150) NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  username VARCHAR(50) NOT NULL CHECK (username ~ '^[a-zA-Z0-9_]{3,50}$'),
  email VARCHAR(255),
  phone_e164 VARCHAR(20) CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  password_hash VARCHAR(255) NOT NULL,
  birth_date DATE,
  gender VARCHAR(20) CHECK (gender IS NULL OR gender IN ('male', 'female', 'unspecified')),
  bio VARCHAR(300),
  preferred_language VARCHAR(5) NOT NULL DEFAULT 'ar' CHECK (preferred_language IN ('ar', 'en')),
  phone_verified_at TIMESTAMPTZ,
  email_verified_at TIMESTAMPTZ,
  account_visibility VARCHAR(10) NOT NULL DEFAULT 'public' CHECK (account_visibility IN ('public', 'private')),
  account_status VARCHAR(25) NOT NULL DEFAULT 'pending_verification' CHECK (
    account_status IN (
      'pending_verification',
      'active',
      'deactivated',
      'restricted',
      'suspended',
      'deletion_scheduled',
      'deleted_anonymized'
    )
  ),
  restricted_until TIMESTAMPTZ,
  security_version INTEGER NOT NULL DEFAULT 1 CHECK (security_version >= 1),
  accepted_rules_version VARCHAR(20) NOT NULL DEFAULT '1.0',
  last_login_at TIMESTAMPTZ,
  anonymized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower
  ON users (LOWER(username));

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
  ON users (LOWER(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_e164
  ON users (phone_e164)
  WHERE phone_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_status
  ON users (account_status, created_at DESC);

-- ----------------------------------------------------------------------------
-- Sessions & Refresh Token Rotation (with Token Family Reuse Detection)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_sessions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_family_id UUID NOT NULL,
  refresh_token_hash VARCHAR(128) NOT NULL UNIQUE,
  replaced_by_session_id BIGINT REFERENCES user_sessions(id) ON DELETE SET NULL,
  user_agent VARCHAR(300),
  ip_address INET,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoke_reason VARCHAR(50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
  ON user_sessions (user_id, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_user_sessions_family
  ON user_sessions (token_family_id);

-- ----------------------------------------------------------------------------
-- Unified Verification Tokens (Phone OTP, Email Verify, Password Reset)
-- Stored as HMAC-SHA256 with off-database secret; never plaintext (NFR-01)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS verification_tokens (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose VARCHAR(30) NOT NULL CHECK (purpose IN ('phone_otp', 'email_verify', 'password_reset')),
  channel_target VARCHAR(255) NOT NULL,
  token_hash VARCHAR(128) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_verif_lookup
  ON verification_tokens (purpose, channel_target, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_verif_user_purpose
  ON verification_tokens (user_id, purpose, created_at DESC);

-- ----------------------------------------------------------------------------
-- Optional Two-Factor Authentication (TOTP encrypted via AES-256-GCM)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS two_factor_settings (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  method VARCHAR(30) NOT NULL DEFAULT 'totp' CHECK (method IN ('totp')),
  secret_encrypted TEXT,
  secret_iv VARCHAR(64),
  secret_tag VARCHAR(64),
  enabled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS two_factor_recovery_codes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash VARCHAR(128) NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_2fa_recovery_user_unused
  ON two_factor_recovery_codes (user_id)
  WHERE used_at IS NULL;

-- ----------------------------------------------------------------------------
-- Account Lifecycle Requests (Deactivation / Scheduled Permanent Deletion)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_lifecycle_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  request_type VARCHAR(25) NOT NULL CHECK (request_type IN ('deactivate', 'reactivate', 'permanent_delete')),
  request_status VARCHAR(25) NOT NULL DEFAULT 'pending' CHECK (request_status IN ('pending', 'cancelled', 'completed')),
  scheduled_for TIMESTAMPTZ,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lifecycle_user_status
  ON account_lifecycle_requests (user_id, request_status, requested_at DESC);

-- ----------------------------------------------------------------------------
-- Persistent Auth Rate Limiting Buckets (NFR-02: Exponential Backoff, No Permanent Lock)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key VARCHAR(255) PRIMARY KEY,
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  escalation_level SMALLINT NOT NULL DEFAULT 0 CHECK (escalation_level >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- Platform RBAC (Strict separation from Group/Page resource roles)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roles (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE CHECK (code IN ('SUPER_ADMIN', 'ADMIN', 'MODERATOR')),
  name_ar VARCHAR(100) NOT NULL,
  name_en VARCHAR(100) NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name_ar VARCHAR(120) NOT NULL,
  name_en VARCHAR(120) NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id BIGINT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_roles (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  assigned_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_user
  ON user_roles (user_id);

-- ----------------------------------------------------------------------------
-- Immutable Append-Only Audit Logs (FR-26, NFR-13: >= 180 days retention)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  actor_role_snapshot VARCHAR(40),
  action_code VARCHAR(80) NOT NULL,
  target_type VARCHAR(40),
  target_id BIGINT,
  rule_code VARCHAR(50),
  reason TEXT,
  before_data JSONB,
  after_data JSONB,
  ip_address INET,
  request_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
  ON audit_logs (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
  ON audit_logs (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
  ON audit_logs (action_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_target
  ON audit_logs (target_type, target_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_logs_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and immutable (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_logs_mutation();

-- ----------------------------------------------------------------------------
-- Seed Canonical Platform Roles & Atomic Permissions
-- ----------------------------------------------------------------------------
INSERT INTO roles (code, name_ar, name_en, description)
VALUES
  ('SUPER_ADMIN', 'مدير النظام الأعلى', 'Super Administrator', 'Full governance authority including admin role management and complete audit visibility.'),
  ('ADMIN', 'مدير المنصة', 'Platform Administrator', 'User management, moderator assignment, community rules, ads & monetization approvals.'),
  ('MODERATOR', 'مشرف محتوى', 'Content Moderator', 'Report review, moderation actions, and independent appeal review.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO permissions (code, name_ar, name_en, description)
VALUES
  ('moderation:reports:read', 'عرض البلاغات', 'Read Reports', 'View pending and historical user/system reports.'),
  ('moderation:actions:create', 'اتخاذ قرار إشرافي', 'Create Moderation Actions', 'Issue graduated moderation decisions with mandatory reason and rule code.'),
  ('moderation:appeals:review', 'مراجعة الاعتراضات', 'Review Appeals', 'Review appeals on actions taken by other moderators.'),
  ('users:manage', 'إدارة المستخدمين', 'Manage Users', 'Inspect users, execute account anonymization, and handle administrative status changes.'),
  ('roles:assign:moderator', 'تعيين المشرفين', 'Assign Moderators', 'Assign or revoke the MODERATOR platform role.'),
  ('roles:assign:admin', 'تعيين المديرين', 'Assign Administrators', 'Assign or revoke ADMIN and SUPER_ADMIN platform roles.'),
  ('rules:manage', 'إدارة القواعد والكلمات المحظورة', 'Manage Rules & Banned Words', 'Publish versioned community rules and maintain banned word lists.'),
  ('audit:logs:read', 'مراجعة سجل التدقيق', 'Read Audit Logs', 'Inspect immutable administrative and security audit logs.'),
  ('ads:review', 'مراجعة الإعلانات', 'Review Ads', 'Approve or reject submitted contextual advertising campaigns.'),
  ('monetization:payouts:approve', 'اعتماد طلبات السحب', 'Approve Payouts', 'Approve creator monetization payout requests.')
ON CONFLICT (code) DO NOTHING;

-- Assign permissions to MODERATOR
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN (
  'moderation:reports:read',
  'moderation:actions:create',
  'moderation:appeals:review'
)
WHERE r.code = 'MODERATOR'
ON CONFLICT DO NOTHING;

-- Assign permissions to ADMIN
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN (
  'moderation:reports:read',
  'moderation:actions:create',
  'moderation:appeals:review',
  'users:manage',
  'roles:assign:moderator',
  'rules:manage',
  'audit:logs:read',
  'ads:review',
  'monetization:payouts:approve'
)
WHERE r.code = 'ADMIN'
ON CONFLICT DO NOTHING;

-- Assign ALL permissions to SUPER_ADMIN
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.code = 'SUPER_ADMIN'
ON CONFLICT DO NOTHING;
