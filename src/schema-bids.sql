-- The editor generation is separate from the immutable revision of each issue.
CREATE TABLE IF NOT EXISTS bid_proposals (
 draft_id integer PRIMARY KEY REFERENCES tender_drafts(id),
 revision integer NOT NULL, proposal jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS bid_checks (
 draft_id integer PRIMARY KEY REFERENCES tender_drafts(id),
 revision integer NOT NULL, token uuid NOT NULL,
 state text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bid_outputs (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 draft_id integer NOT NULL REFERENCES tender_drafts(id), revision integer NOT NULL,
 archive_id integer REFERENCES tender_archives(id),
 kind text NOT NULL CHECK(kind IN ('docx','pdf','xlsx','report','signed')),
 name text NOT NULL, document bytea NOT NULL, actor integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bid_outputs_by_draft ON bid_outputs(draft_id,revision);
CREATE INDEX IF NOT EXISTS bid_outputs_by_archive ON bid_outputs(archive_id);
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS bid_branch_id integer REFERENCES branches(id);

CREATE TABLE IF NOT EXISTS bid_format_templates (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 branch_id integer NOT NULL REFERENCES branches(id),
 owner_id integer NOT NULL REFERENCES users(id),
 format jsonb NOT NULL,
 version integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bid_formats_by_branch ON bid_format_templates(branch_id,updated_at DESC);
