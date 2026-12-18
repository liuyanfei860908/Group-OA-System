ALTER TABLE users ADD COLUMN IF NOT EXISTS workflow_access jsonb NOT NULL DEFAULT '{"apply":[],"approve":[]}'
  CHECK (jsonb_typeof(workflow_access) = 'object');

CREATE TABLE IF NOT EXISTS workflow_templates (
  kind text PRIMARY KEY CHECK (kind IN ('payment', 'procurement', 'seal', 'travel', 'leave')),
  revision integer NOT NULL CHECK (revision > 0),
  nodes jsonb NOT NULL CHECK (jsonb_typeof(nodes) = 'array')
);

CREATE TABLE IF NOT EXISTS workflow_requests (
  id serial PRIMARY KEY,
  client_key uuid NOT NULL,
  kind text NOT NULL REFERENCES workflow_templates(kind),
  applicant_id integer NOT NULL REFERENCES users(id),
  applicant_name text NOT NULL,
  organization_id integer REFERENCES branches(id),
  title text NOT NULL,
  description text NOT NULL,
  form_data jsonb NOT NULL CHECK (jsonb_typeof(form_data) = 'object'),
  template_revision integer NOT NULL,
  nodes jsonb NOT NULL CHECK (jsonb_typeof(nodes) = 'array'),
  step integer NOT NULL DEFAULT 0 CHECK (step >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned', 'withdrawn')),
  history jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (applicant_id, client_key)
);

CREATE INDEX IF NOT EXISTS workflow_requests_applicant ON workflow_requests(applicant_id, kind, id DESC);
CREATE INDEX IF NOT EXISTS workflow_requests_pending ON workflow_requests(kind, id DESC) WHERE status = 'pending';

-- Existing template revisions and application snapshots remain usable after the editor upgrade.
ALTER TABLE workflow_templates DROP CONSTRAINT IF EXISTS workflow_templates_kind_check;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '其他';
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS form_schema jsonb;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}';
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS preset boolean NOT NULL DEFAULT false;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS owner_id integer REFERENCES users(id);
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS organization_id integer REFERENCES branches(id);
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS draft jsonb;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS draft_revision integer NOT NULL DEFAULT 0;
ALTER TABLE workflow_templates ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS workflow_versions (
  kind text NOT NULL REFERENCES workflow_templates(kind),
  revision integer NOT NULL,
  definition jsonb NOT NULL,
  published_by integer REFERENCES users(id),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, revision)
);

ALTER TABLE workflow_requests DROP CONSTRAINT IF EXISTS workflow_requests_status_check;
ALTER TABLE workflow_requests ADD CONSTRAINT workflow_requests_status_check
  CHECK (status IN ('pending','approved','returned','withdrawn','rejected'));
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS workflow_name text;
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS form_schema jsonb;
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS source_definition jsonb;
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS execution jsonb;
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS ended_at timestamptz;
ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS lock_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS workflow_tasks (
  request_id integer NOT NULL REFERENCES workflow_requests(id),
  node_id text NOT NULL,
  grant_kind text NOT NULL,
  reviewer_ids integer[] NOT NULL,
  passed_ids integer[] NOT NULL DEFAULT '{}',
  due_at timestamptz,
  last_reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, node_id)
);
CREATE INDEX IF NOT EXISTS workflow_tasks_reviewers ON workflow_tasks USING gin(reviewer_ids);
CREATE INDEX IF NOT EXISTS workflow_tasks_due ON workflow_tasks(due_at) WHERE due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflow_messages (
  id serial PRIMARY KEY,
  request_id integer NOT NULL REFERENCES workflow_requests(id),
  recipient_id integer NOT NULL REFERENCES users(id),
  message text NOT NULL,
  can_view boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_messages_inbox ON workflow_messages(recipient_id, id DESC);

CREATE TABLE IF NOT EXISTS workflow_files (
  id serial PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id),
  request_id integer REFERENCES workflow_requests(id),
  filename text NOT NULL,
  image boolean NOT NULL DEFAULT false,
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_files_request ON workflow_files(request_id);
ALTER TABLE workflow_files ADD COLUMN IF NOT EXISTS invoice_data jsonb;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS workflow_file_id integer REFERENCES workflow_files(id);
CREATE UNIQUE INDEX IF NOT EXISTS attachments_workflow_invoice
  ON attachments (kind, record_id, workflow_file_id) WHERE workflow_file_id IS NOT NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS workflow_request_id integer UNIQUE REFERENCES workflow_requests(id);

CREATE TABLE IF NOT EXISTS workflow_assignment_groups (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  members integer[] NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_organization_leads (
  organization_key text PRIMARY KEY,
  leader_id integer NOT NULL REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS workflow_supervisors (
  employee_id integer PRIMARY KEY REFERENCES users(id),
  supervisor_id integer NOT NULL REFERENCES users(id),
  CHECK (employee_id <> supervisor_id)
);

CREATE TABLE IF NOT EXISTS workflow_delivery_queue (
  id bigserial PRIMARY KEY,
  request_id integer NOT NULL REFERENCES workflow_requests(id),
  channel text NOT NULL CHECK(channel IN ('wecom','dingtalk')),
  body text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS workflow_delivery_pending ON workflow_delivery_queue(next_attempt)
  WHERE sent_at IS NULL AND attempts<6;

ALTER TABLE workflow_requests ADD COLUMN IF NOT EXISTS payment_type_id integer REFERENCES data_dictionaries(id);
