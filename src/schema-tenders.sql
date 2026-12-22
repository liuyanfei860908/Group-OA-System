CREATE TABLE IF NOT EXISTS tender_models (
  provider text PRIMARY KEY,
  model text NOT NULL,
  credential bytea NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tender_models ADD COLUMN IF NOT EXISTS platform text;

CREATE TABLE IF NOT EXISTS tender_drafts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id),
  title text NOT NULL,
  content text NOT NULL,
  analysis jsonb,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tender_drafts_owner_id_idx ON tender_drafts(owner_id, id DESC);

CREATE TABLE IF NOT EXISTS tender_projects (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id),
  responsible_id integer NOT NULL REFERENCES users(id),
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('planned','preparing','submitted','opened','won','lost','withdrawn')),
  platform text NOT NULL DEFAULT '',
  computer text NOT NULL DEFAULT '',
  opening_date date,
  revision integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS tender_projects_owner_idx ON tender_projects(owner_id, id DESC);
CREATE INDEX IF NOT EXISTS tender_projects_responsible_idx ON tender_projects(responsible_id, id DESC);

ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS platform_id integer REFERENCES data_dictionaries(id);
ALTER TABLE tender_projects ADD COLUMN IF NOT EXISTS computer_id integer REFERENCES data_dictionaries(id);

ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS project_id integer REFERENCES tender_projects(id);
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS requirements text NOT NULL DEFAULT '';
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS model_provider text NOT NULL DEFAULT '';
ALTER TABLE tender_drafts ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS tender_materials (
  draft_id integer NOT NULL REFERENCES tender_drafts(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  requirement text NOT NULL,
  notes text NOT NULL DEFAULT '',
  confirmed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (draft_id, item_key)
);

CREATE TABLE IF NOT EXISTS tender_material_files (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  draft_id integer NOT NULL,
  item_key text NOT NULL,
  filename text NOT NULL,
  mime_type text NOT NULL,
  digest text NOT NULL,
  extracted text NOT NULL DEFAULT '',
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 20971520),
  FOREIGN KEY (draft_id, item_key) REFERENCES tender_materials(draft_id, item_key) ON DELETE CASCADE,
  UNIQUE (draft_id, item_key, digest)
);

CREATE TABLE IF NOT EXISTS tender_archives (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  draft_id integer NOT NULL REFERENCES tender_drafts(id),
  project_id integer REFERENCES tender_projects(id),
  revision integer NOT NULL,
  title text NOT NULL,
  document bytea NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (draft_id, revision)
);
