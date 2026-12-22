CREATE TABLE IF NOT EXISTS branches (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  username text NOT NULL UNIQUE,
  name text NOT NULL,
  branch_id integer REFERENCES branches(id),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT true
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_never_expires boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_ids integer[] CONSTRAINT users_scope_branch_ids_check
  CHECK (branch_ids IS NULL OR (cardinality(branch_ids) > 1 AND branch_id IS NOT NULL AND branch_id = ANY(branch_ids)));
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute
    WHERE attrelid='users'::regclass AND attname='organization_branch_id' AND NOT attisdropped) THEN
    ALTER TABLE users ADD COLUMN organization_branch_id integer REFERENCES branches(id);
    UPDATE users SET organization_branch_id=branch_id WHERE branch_id IS NOT NULL;
  END IF;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sector_ids integer[];
ALTER TABLE users ADD COLUMN IF NOT EXISTS project_ids integer[];
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_key text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notifications_muted boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_jpeg bytea
  CHECK (octet_length(avatar_jpeg) <= 131072);
ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_access jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(chat_access) = 'object');
ALTER TABLE branches ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS parent_id integer REFERENCES branches(id);
ALTER TABLE branches ADD COLUMN IF NOT EXISTS avatar_jpeg bytea CHECK (octet_length(avatar_jpeg) <= 131072);
ALTER TABLE branches ADD COLUMN IF NOT EXISTS avatar_revision integer NOT NULL DEFAULT 0;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS avatar_preset smallint CHECK (avatar_preset BETWEEN 1 AND 10);
CREATE INDEX IF NOT EXISTS current_branch_parent ON branches(parent_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS group_organization (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  name text NOT NULL,
  avatar_jpeg bytea CHECK (octet_length(avatar_jpeg) <= 131072),
  avatar_revision integer NOT NULL DEFAULT 0
);
ALTER TABLE group_organization ADD COLUMN IF NOT EXISTS avatar_preset smallint CHECK (avatar_preset BETWEEN 1 AND 10);
INSERT INTO group_organization (name) VALUES ('某某集团') ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS current_username ON users(username) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS current_branch_code ON branches(code) WHERE deleted_at IS NULL;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
ALTER TABLE branches DROP CONSTRAINT IF EXISTS branches_code_key;

CREATE TABLE IF NOT EXISTS user_roles (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL,
  PRIMARY KEY (user_id, role)
);
ALTER TABLE user_roles DROP CONSTRAINT IF EXISTS user_roles_role_check;
INSERT INTO user_roles (user_id, role)
SELECT existing.user_id, replacement.role
FROM user_roles existing CROSS JOIN (VALUES ('finance_entry'), ('finance_review')) replacement(role)
WHERE existing.role = 'finance'
ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE role = 'finance';
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('admin', 'group_viewer', 'branch_viewer', 'business_export', 'news_publisher', 'manager', 'project', 'project_delete', 'contract_delete', 'invoice_delete', 'payment_delete', 'finance_entry', 'finance_review', 'tender','tender_project','tender_maker','tender_review','tender_library','tender_sensitive','workflow_manager','org_company_admin','org_department_admin'));
UPDATE users u SET sector_ids = NULL WHERE u.sector_ids IS NOT NULL
  AND EXISTS (SELECT FROM user_roles r WHERE r.user_id = u.id AND r.role = 'admin');

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS chat_seen_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS client_type text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS replaced_until timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_user_client ON sessions(user_id,client_type) WHERE client_type IS NOT NULL;

CREATE TABLE IF NOT EXISTS qr_login_challenges (
  id text PRIMARY KEY,
  browser_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  approved_session text
);
CREATE INDEX IF NOT EXISTS qr_login_challenges_expires ON qr_login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS login_throttles (
  key text PRIMARY KEY,
  attempts integer NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS login_throttles_expires ON login_throttles(expires_at);

CREATE TABLE IF NOT EXISTS group_news (
  id serial PRIMARY KEY,
  title text NOT NULL, body text NOT NULL, category text NOT NULL, author text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(), withdrawn_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_events (
  id bigserial PRIMARY KEY,
  actor_id integer REFERENCES users(id),
  actor_name text,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  branch_id integer REFERENCES branches(id),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS audit_events_entity ON audit_events(entity, entity_id, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_branch ON audit_events(branch_id, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_personal_review ON audit_events(actor_id, entity, id DESC)
  WHERE action IN ('approve', 'return');

CREATE TABLE IF NOT EXISTS personal_review_archives (
  reviewer_id integer NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('contracts','changes','invoices','payments','tenders','library-proposals')),
  review_id bigint NOT NULL CHECK (review_id > 0),
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (reviewer_id,kind,review_id)
);

CREATE TABLE IF NOT EXISTS android_releases (
  version_code integer PRIMARY KEY CHECK (version_code > 0),
  version_name text NOT NULL,
  notes text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size integer NOT NULL CHECK (size > 0),
  stored_name text NOT NULL UNIQUE,
  published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS system_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  contract_directory text NOT NULL DEFAULT ''
    CHECK (contract_directory = '' OR (left(contract_directory, 1) = '/' AND contract_directory <> '/'))
);
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS invoice_directory text NOT NULL DEFAULT ''
  CHECK (invoice_directory = '' OR (left(invoice_directory, 1) = '/' AND invoice_directory <> '/'));
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS tender_directory text NOT NULL DEFAULT ''
  CHECK (tender_directory = '' OR (left(tender_directory, 1) = '/' AND tender_directory <> '/'));
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS project_directory text NOT NULL DEFAULT ''
  CHECK (project_directory = '' OR (left(project_directory, 1) = '/' AND project_directory <> '/'));
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS test_software_mode boolean NOT NULL DEFAULT false;
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS settings_menu_order text[] NOT NULL DEFAULT '{}';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS theme_default text NOT NULL DEFAULT 'classic';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS theme_published text[] NOT NULL
  DEFAULT ARRAY['classic', 'pine', 'twilight', 'sand', 'graphite', 'obsidian'] CHECK (theme_default = ANY(theme_published));

-- Publish Obsidian once on upgrade while preserving later administrator changes.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE d.adrelid='system_settings'::regclass AND a.attname='theme_published'
      AND pg_get_expr(d.adbin,d.adrelid) NOT LIKE '%''obsidian''%') THEN
    UPDATE system_settings SET theme_published=array_append(theme_published,'obsidian')
      WHERE NOT ('obsidian'=ANY(theme_published));
    ALTER TABLE system_settings ALTER COLUMN theme_published
      SET DEFAULT ARRAY['classic', 'pine', 'twilight', 'sand', 'graphite', 'obsidian'];
  END IF;
END $$;

-- Publish the 2027 preset once without changing the default theme or later administrator choices.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE d.adrelid='system_settings'::regclass AND a.attname='theme_published'
      AND pg_get_expr(d.adbin,d.adrelid) NOT LIKE '%''new-year-2027''%') THEN
    UPDATE system_settings SET theme_published=array_append(theme_published,'new-year-2027')
      WHERE NOT ('new-year-2027'=ANY(theme_published));
    ALTER TABLE system_settings ALTER COLUMN theme_published
      SET DEFAULT ARRAY['classic', 'pine', 'twilight', 'sand', 'graphite', 'obsidian', 'new-year-2027'];
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS data_dictionaries (
  id serial PRIMARY KEY,
  category text NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 99999),
  UNIQUE (category, code)
);

ALTER TABLE data_dictionaries DROP CONSTRAINT IF EXISTS data_dictionaries_check;
ALTER TABLE data_dictionaries ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS data_dictionaries_visible_label_key ON data_dictionaries(category, label) WHERE deleted_at IS NULL;
ALTER TABLE data_dictionaries DROP CONSTRAINT IF EXISTS data_dictionaries_category_label_key;
ALTER TABLE data_dictionaries ADD COLUMN IF NOT EXISTS contract_kind text;
ALTER TABLE data_dictionaries ADD COLUMN IF NOT EXISTS contract_kind_label text;
ALTER TABLE data_dictionaries ADD COLUMN IF NOT EXISTS upstream_party_b_manual boolean NOT NULL DEFAULT false;
ALTER TABLE data_dictionaries ADD COLUMN IF NOT EXISTS organization_structure text
  CHECK (organization_structure IN ('company', 'branch_department', 'group_department'));

WITH initial_settings AS (
  INSERT INTO system_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING RETURNING id
)
INSERT INTO data_dictionaries (category, code, label, sort_order, contract_kind)
SELECT seed.category, seed.code, seed.label, seed.sort_order,
  CASE WHEN seed.category = 'contract_types' THEN seed.code END FROM initial_settings
CROSS JOIN (VALUES
  ('sectors', 'sector_a', '示例板块一', 10),
  ('sectors', 'sector_b', '示例板块二', 20),
  ('sectors', 'sector_c', '示例板块三', 30),
  ('sectors', 'other', '其他', 40),
  ('contract_types', 'upstream', '对上总包', 10),
  ('contract_types', 'supply', '对下供应', 20),
  ('contract_types', 'subcontract', '对下分包', 30)
) AS seed(category, code, label, sort_order)
ON CONFLICT DO NOTHING;

UPDATE data_dictionaries SET contract_kind = code WHERE category = 'contract_types' AND contract_kind IS NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'data_dictionaries_category_v2_check'
    AND conrelid = 'data_dictionaries'::regclass AND pg_get_constraintdef(oid) LIKE '%company_certificate_types%') THEN
    ALTER TABLE data_dictionaries DROP CONSTRAINT IF EXISTS data_dictionaries_category_check;
    ALTER TABLE data_dictionaries DROP CONSTRAINT IF EXISTS data_dictionaries_category_v2_check;
    ALTER TABLE data_dictionaries ADD CONSTRAINT data_dictionaries_category_v2_check
      CHECK (category IN ('sectors', 'contract_types', 'contractors', 'tender_platforms', 'tender_computers', 'company_certificate_types'));
    INSERT INTO data_dictionaries(category,code,label,sort_order) VALUES
      ('company_certificate_types','CT-LICENCE','营业执照副本',10),
      ('company_certificate_types','CT-QUALIFICATION','企业资质',20),
      ('company_certificate_types','CT-ENVIRONMENT','环境管理体系认证',30),
      ('company_certificate_types','CT-QUALITY','质量管理体系认证',40),
      ('company_certificate_types','CT-HEALTH','职业健康安全管理体系认证',50)
    ON CONFLICT DO NOTHING;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'data_dictionaries_category_v2_check'
    AND conrelid = 'data_dictionaries'::regclass AND pg_get_constraintdef(oid) LIKE '%organization_types%') THEN
    ALTER TABLE data_dictionaries DROP CONSTRAINT data_dictionaries_category_v2_check;
    ALTER TABLE data_dictionaries ADD CONSTRAINT data_dictionaries_category_v2_check
      CHECK (category IN ('sectors', 'contract_types', 'contractors', 'tender_platforms', 'tender_computers', 'company_certificate_types', 'organization_types'));
    INSERT INTO data_dictionaries(category, code, label, sort_order) VALUES
      ('organization_types', 'company', '分/子公司', 10),
      ('organization_types', 'branch_department', '分/子部门', 20),
      ('organization_types', 'group_department', '集团部门', 30);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'data_dictionaries_category_v2_check'
    AND conrelid = 'data_dictionaries'::regclass AND pg_get_constraintdef(oid) LIKE '%receipt_types%') THEN
    ALTER TABLE data_dictionaries DROP CONSTRAINT data_dictionaries_category_v2_check;
    ALTER TABLE data_dictionaries ADD CONSTRAINT data_dictionaries_category_v2_check
      CHECK (category IN ('sectors', 'contract_types', 'contractors', 'tender_platforms', 'tender_computers', 'company_certificate_types',
        'organization_types', 'position_names', 'job_grades', 'receipt_types'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'data_dictionaries_contract_kind_v2_check'
    AND conrelid = 'data_dictionaries'::regclass) THEN
    ALTER TABLE data_dictionaries DROP CONSTRAINT IF EXISTS data_dictionaries_contract_kind_check;
    ALTER TABLE data_dictionaries ADD CONSTRAINT data_dictionaries_contract_kind_v2_check CHECK (
      (category <> 'contract_types' AND contract_kind IS NULL) OR
      (category = 'contract_types' AND contract_kind IS NOT NULL AND contract_kind IN ('upstream', 'supply', 'subcontract'))
    );
  END IF;
END $$;

UPDATE data_dictionaries SET organization_structure=code
WHERE category='organization_types' AND organization_structure IS NULL
  AND code IN ('company', 'branch_department', 'group_department');

CREATE TABLE IF NOT EXISTS backup_schedule (
  id integer PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  daily_time time NOT NULL DEFAULT '02:00',
  directory text NOT NULL DEFAULT '',
  next_run_at timestamptz,
  heartbeat_at timestamptz,
  lease_until timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_result text,
  last_message text
);
INSERT INTO backup_schedule (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION next_daily_backup(daily time, reference timestamptz)
RETURNS timestamptz LANGUAGE SQL STABLE AS $$
  SELECT (local_now::date + daily + CASE WHEN local_now::time >= daily THEN interval '1 day' ELSE interval '0' END)
    AT TIME ZONE 'Asia/Shanghai' FROM (SELECT reference AT TIME ZONE 'Asia/Shanghai' AS local_now) t;
$$;

ALTER TABLE users ADD COLUMN IF NOT EXISTS sidebar_order jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS desktop_releases (
  fingerprint text PRIMARY KEY,
  version text NOT NULL UNIQUE,
  published_at timestamptz NOT NULL DEFAULT now(),
  notes text NOT NULL DEFAULT '电脑端应用更新',
  backfilled boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  label text NOT NULL,
  token_hash text UNIQUE NOT NULL,
  ledger_write boolean NOT NULL DEFAULT false,
  workflow_apply boolean NOT NULL DEFAULT false,
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz
);
-- NULL identifies tokens issued before granular grants. Never expand them during migration.
ALTER TABLE agent_tokens ADD COLUMN IF NOT EXISTS scopes text[];
CREATE INDEX IF NOT EXISTS agent_tokens_user ON agent_tokens(user_id) WHERE revoked_at IS NULL;

-- A disabled account must not regain its old agent credentials when reactivated.
CREATE OR REPLACE FUNCTION revoke_user_agent_tokens() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE agent_tokens SET revoked_at=now() WHERE user_id=NEW.id AND revoked_at IS NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER revoke_agent_tokens AFTER UPDATE ON users FOR EACH ROW
  WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash OR (OLD.active AND NOT NEW.active)
    OR (NOT OLD.must_change_password AND NEW.must_change_password) OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
  EXECUTE FUNCTION revoke_user_agent_tokens();
