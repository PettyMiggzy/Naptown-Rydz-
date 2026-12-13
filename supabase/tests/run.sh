#!/usr/bin/env bash
# Run migrations + tests against a throwaway database on a local Postgres 16 with PostGIS.
# Usage: PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${TEST_DB:-gocruz_test_$$}
createdb "$DB"
trap 'dropdb --if-exists --force "$DB"' EXIT
psql -q -o /dev/null -v ON_ERROR_STOP=1 -d "$DB" -f tests/00_supabase_stub.sql
for f in migrations/*.sql; do psql -q -o /dev/null -v ON_ERROR_STOP=1 -d "$DB" -f "$f"; done
for f in tests/[1-9]*.sql; do psql -q -o /dev/null -v ON_ERROR_STOP=1 -d "$DB" -f "$f"; done
