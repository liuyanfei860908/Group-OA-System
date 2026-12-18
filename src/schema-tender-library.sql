CREATE TABLE IF NOT EXISTS tender_library_records (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('performance','company','supplier','report')),
  branch_id integer REFERENCES branches(id),
  supplier_id integer REFERENCES supplier_catalog(id),
  contract_id integer REFERENCES contracts(id),
  sensitive boolean NOT NULL DEFAULT false,
  grant_branches integer[] NOT NULL DEFAULT '{}',
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('supplier','report')) = (supplier_id IS NOT NULL)),
  CHECK (contract_id IS NULL OR kind = 'performance')
);
ALTER TABLE tender_library_records ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS tender_library_active_contract ON tender_library_records(contract_id) WHERE deleted_at IS NULL;
ALTER TABLE tender_library_records DROP CONSTRAINT IF EXISTS tender_library_records_contract_id_key;

CREATE TABLE IF NOT EXISTS tender_library_versions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id integer NOT NULL REFERENCES tender_library_records(id),
  number integer NOT NULL CHECK (number > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','superseded')),
  title text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  valid_from date,
  valid_to date,
  created_by integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE(record_id, number),
  CHECK (valid_to >= valid_from)
);
ALTER TABLE tender_library_versions ADD COLUMN IF NOT EXISTS company_type_id integer REFERENCES data_dictionaries(id);
CREATE INDEX IF NOT EXISTS tender_library_company_type ON tender_library_versions(company_type_id) WHERE company_type_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tender_library_published ON tender_library_versions(record_id) WHERE status='published';
CREATE UNIQUE INDEX IF NOT EXISTS tender_library_draft ON tender_library_versions(record_id) WHERE status='draft';
CREATE TABLE IF NOT EXISTS tender_library_files (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version_id integer NOT NULL REFERENCES tender_library_versions(id),
  filename text NOT NULL,
  mime_type text NOT NULL,
  digest text NOT NULL,
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 20971520),
  source_attachment_id integer,
  UNIQUE(version_id, digest)
);
ALTER TABLE tender_material_files ADD COLUMN IF NOT EXISTS library_provenance jsonb;
ALTER TABLE tender_material_files ADD COLUMN IF NOT EXISTS library_sensitive boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS tender_library_proposals (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  draft_id integer NOT NULL REFERENCES tender_drafts(id),
  file_id integer NOT NULL,
  branch_id integer REFERENCES branches(id),
  kind text NOT NULL CHECK (kind IN ('performance','company','supplier','report')),
  title text NOT NULL, note text NOT NULL DEFAULT '',
  sensitive boolean NOT NULL,
  filename text NOT NULL, mime_type text NOT NULL, digest text NOT NULL,
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 20971520),
  submitted_by integer NOT NULL REFERENCES users(id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decision_note text NOT NULL DEFAULT '', reviewed_by integer REFERENCES users(id), reviewed_at timestamptz,
  version_id integer UNIQUE REFERENCES tender_library_versions(id),
  UNIQUE(draft_id,file_id)
);
CREATE INDEX IF NOT EXISTS tender_library_proposal_queue ON tender_library_proposals(branch_id,id) WHERE status='pending';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint
    WHERE conrelid='tender_library_records'::regclass AND conname='tender_library_records_owner_kind_check') THEN
    ALTER TABLE tender_library_records
      DROP CONSTRAINT IF EXISTS tender_library_records_kind_check,
      DROP CONSTRAINT IF EXISTS tender_library_records_check,
      ADD CONSTRAINT tender_library_records_kind_check
        CHECK (kind IN ('performance','company','company_other','supplier_performance','supplier','report')),
      ADD CONSTRAINT tender_library_records_owner_kind_check
        CHECK ((kind IN ('supplier_performance','supplier','report')) = (supplier_id IS NOT NULL));
    ALTER TABLE tender_library_proposals
      DROP CONSTRAINT IF EXISTS tender_library_proposals_kind_check,
      ADD CONSTRAINT tender_library_proposals_kind_check
        CHECK (kind IN ('performance','company','company_other','supplier_performance','supplier','report'));
  END IF;
END $$;
