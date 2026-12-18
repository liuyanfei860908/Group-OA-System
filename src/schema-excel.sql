CREATE TABLE IF NOT EXISTS excel_imports (
    token UUID PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    rows JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_count INTEGER
);

CREATE INDEX IF NOT EXISTS excel_imports_pending_idx
    ON excel_imports(created_at) WHERE confirmed_count IS NULL;
