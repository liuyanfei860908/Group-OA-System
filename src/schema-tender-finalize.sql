ALTER TABLE tender_materials ADD COLUMN IF NOT EXISTS confirmed_branch_id integer REFERENCES branches(id);
ALTER TABLE tender_archives ADD COLUMN IF NOT EXISTS pdf_document bytea;
ALTER TABLE tender_archives ADD COLUMN IF NOT EXISTS snapshot jsonb;
CREATE TABLE IF NOT EXISTS tender_archive_files (
  archive_id integer NOT NULL REFERENCES tender_archives(id),
  kind text NOT NULL CHECK (kind IN ('source','proof','bond')),
  origin_id integer NOT NULL,
  filename text NOT NULL,
  mime_type text NOT NULL,
  digest text NOT NULL,
  document bytea NOT NULL,
  PRIMARY KEY (archive_id, kind, origin_id)
);
