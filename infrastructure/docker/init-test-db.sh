#!/bin/bash
# Creates the isolated test database used by API Vitest suites.
# Safe to re-run. Does not touch the development database.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "postgres" <<-EOSQL
  SELECT 'CREATE DATABASE doculens_test OWNER ${POSTGRES_USER}'
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'doculens_test')\gexec
EOSQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "doculens_test" <<-EOSQL
  CREATE EXTENSION IF NOT EXISTS vector;
EOSQL
