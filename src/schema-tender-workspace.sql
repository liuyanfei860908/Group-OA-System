ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS lot_id integer REFERENCES tender_lots(id);
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS edition smallint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS tender_draft_edition_idx ON tender_drafts(lot_id,edition);
DROP INDEX IF EXISTS tender_draft_lot_idx;
CREATE TABLE IF NOT EXISTS tender_sources (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 draft_id integer NOT NULL REFERENCES tender_drafts(id), name text NOT NULL,
 mime_type text NOT NULL, document bytea NOT NULL, digest text NOT NULL, extracted text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(draft_id,digest)
);
ALTER TABLE tender_materials ADD COLUMN IF NOT EXISTS not_applicable boolean NOT NULL DEFAULT false;
ALTER TABLE tender_materials ADD COLUMN IF NOT EXISTS rationale text NOT NULL DEFAULT '';
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS lot_revision integer;
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS previous_analysis jsonb;

ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS studio jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS tender_versions (
 draft_id integer REFERENCES tender_drafts ON DELETE CASCADE,
 revision integer NOT NULL, actor integer NOT NULL, created_at timestamptz DEFAULT now(),
 content text NOT NULL, studio jsonb NOT NULL, PRIMARY KEY(draft_id,revision)
);
CREATE TABLE IF NOT EXISTS tender_tasks (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 draft_id integer REFERENCES tender_drafts ON DELETE CASCADE, actor integer NOT NULL,
 revision integer NOT NULL, kind text NOT NULL, provider text NOT NULL,
 state text NOT NULL, parts jsonb NOT NULL, results jsonb DEFAULT '[]', error text,
 updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tender_tasks_by_draft ON tender_tasks(draft_id, actor, id DESC);
CREATE TABLE IF NOT EXISTS tender_patterns (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner_id integer NOT NULL,
 category text NOT NULL, title text NOT NULL, body text NOT NULL, document bytea
);
