ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS branch_id integer REFERENCES branches(id);

CREATE TABLE IF NOT EXISTS tender_lots (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES tender_projects(id),
  name text NOT NULL,
  maker_id integer NOT NULL REFERENCES users(id),
  deadline_at timestamptz,
  opening_at timestamptz,
  bond_required boolean NOT NULL DEFAULT false,
  bond_amount numeric(16,2),
  bond_terms text NOT NULL DEFAULT '',
  bond_status text NOT NULL DEFAULT 'none' CHECK (bond_status IN ('none','pending','paid','refunded','forfeited')),
  bond_evidence text NOT NULL DEFAULT '',
  receipt text NOT NULL DEFAULT '',
  result text NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','won','lost','withdrawn','cancelled')),
  result_notes text NOT NULL DEFAULT '',
  review_status text NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft','submitted','returned','approved')),
  submitted_by integer REFERENCES users(id),
  review_note text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1,
  CHECK (bond_amount IS NULL OR bond_amount >= 0),
  CHECK (opening_at IS NULL OR deadline_at IS NULL OR opening_at >= deadline_at)
);
CREATE INDEX IF NOT EXISTS tender_lots_project_idx ON tender_lots(project_id, id);
CREATE INDEX IF NOT EXISTS tender_lots_maker_idx ON tender_lots(maker_id, review_status);
CREATE INDEX IF NOT EXISTS tender_lots_review_idx ON tender_lots(review_status, project_id);

CREATE TABLE IF NOT EXISTS tender_lot_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id integer NOT NULL REFERENCES tender_lots(id),
  revision integer NOT NULL,
  action text NOT NULL,
  actor_id integer NOT NULL REFERENCES users(id),
  actor_name text NOT NULL,
  note text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lot_id, revision)
);

ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS bond_method text NOT NULL DEFAULT '';
ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS computer_id integer REFERENCES data_dictionaries(id);
CREATE TABLE IF NOT EXISTS tender_project_submissions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES tender_projects(id),
  lot_ids integer[] NOT NULL CHECK (cardinality(lot_ids)>0),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','returned','withdrawn')),
  submitted_by integer NOT NULL REFERENCES users(id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by integer REFERENCES users(id),
  decided_at timestamptz,
  reason text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS tender_submissions_pending_idx ON tender_project_submissions(project_id) WHERE status='submitted';
CREATE INDEX IF NOT EXISTS tender_submissions_project_idx ON tender_project_submissions(project_id,id DESC);
ALTER TABLE tender_project_submissions ADD COLUMN IF NOT EXISTS is_deletion boolean NOT NULL DEFAULT false;
ALTER TABLE tender_project_submissions ADD COLUMN IF NOT EXISTS request_reason text NOT NULL DEFAULT '';
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS tender_lot_files (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id integer NOT NULL REFERENCES tender_lots(id),
  kind text NOT NULL CHECK (kind IN ('bond','receipt','result')),
  filename text NOT NULL,
  mime_type text NOT NULL,
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 20971520),
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tender_lot_files_lot_idx ON tender_lot_files(lot_id,id);
ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS bond_proof_required boolean NOT NULL DEFAULT false;

ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS tender_number text NOT NULL DEFAULT '';
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS tenderer text NOT NULL DEFAULT '';
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS tenderer_id integer REFERENCES data_dictionaries(id) ON DELETE SET NULL;
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS default_maker_id integer REFERENCES users(id);
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS deadline_at timestamptz;
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS opening_at timestamptz;
ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS number text NOT NULL DEFAULT '';
ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS platform_id integer REFERENCES data_dictionaries(id);
ALTER TABLE tender_lots ADD COLUMN IF NOT EXISTS bond_deadline_at timestamptz;
ALTER TABLE tender_lots ALTER COLUMN maker_id DROP NOT NULL;
