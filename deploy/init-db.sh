#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password APP_DB_PASSWORD
CREATE ROLE moumou LOGIN PASSWORD :'app_password';
ALTER DATABASE moumou OWNER TO moumou;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
