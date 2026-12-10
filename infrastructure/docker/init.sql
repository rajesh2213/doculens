-- Enable pgvector for future embedding storage.
-- Prisma does not create this extension automatically; it must be enabled at the database level.
-- This script runs once on first container initialization via docker-entrypoint-initdb.d.
CREATE EXTENSION IF NOT EXISTS vector;
