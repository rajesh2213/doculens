# DocuLens

Private document chat for PDFs. Upload a document, wait until it is indexed, then ask questions and get answers grounded in retrieved passages with server-validated citations.

Built as a ViralLens Full Stack Engineer take-home: a small TypeScript monorepo with real auth, private storage, async ingestion, and RAG chat—not a production SaaS.

## What works today

- Email/password auth with opaque HttpOnly sessions
- Private PDF upload, version replacement, download, and soft delete (Cloudflare R2)
- Async extraction → chunking → embeddings → activation (`activeVersionId`)
- Conversations and grounded answers with citation links back to PDF pages
- Document-scoped or multi-document chat (ownership enforced)

## Tech stack

| Area | Choices |
|------|---------|
| Frontend | Next.js App Router, React, TypeScript, Tailwind, TanStack Query, Zod |
| Backend | Express, TypeScript, Prisma, Zod, Argon2id, BullMQ, pdfjs-dist, Pino |
| Data / infra | PostgreSQL + pgvector, Redis, Docker Compose |
| AI | OpenAI embeddings (`text-embedding-3-small`) and chat (`gpt-4o-mini`) |
| Storage | Private Cloudflare R2 (S3-compatible API) |

## Getting started

### Prerequisites

- Node.js 20+
- pnpm 9+ (`packageManager` is `pnpm@9.15.0`)
- Docker with Compose
- OpenAI API key (needed for ingestion and chat)
- Cloudflare R2 credentials (needed for uploads/downloads)

### Install and configure

```bash
pnpm install
cp .env.example .env   # on Windows: copy .env.example .env
```

Edit `.env`. Minimum for a full local run:

- `DATABASE_URL` / `REDIS_URL` — defaults match Docker Compose
- `WEB_URL=http://localhost:3000`
- `NEXT_PUBLIC_API_URL=http://localhost:4000`
- `OPENAI_API_KEY=…`
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT`

The API boots without OpenAI/R2, but uploads and chat fail closed until those are set. See `.env.example` for the full list.

### Start Postgres + Redis

```bash
pnpm docker:up
```

This starts `pgvector/pgvector:pg16` on `5432` and Redis on `6379`. First init enables `vector` and creates `doculens_test`.

If host port `5432` is already taken (common on Windows with a local Postgres install), either stop that service or publish the Compose Postgres port to something else and update `DATABASE_URL` accordingly.

### Migrate and run

```bash
pnpm db:migrate:deploy
pnpm db:generate
pnpm dev
```

`pnpm dev` builds `@doculens/shared`, then runs the web app and API together. The API process also runs the ingestion and storage-cleanup workers in-process. For a dedicated worker process:

```bash
pnpm --filter @doculens/api worker
```

| Service | URL |
|---------|-----|
| Web | http://localhost:3000 |
| API | http://localhost:4000 |
| Health | http://localhost:4000/api/health |

### Useful commands

```bash
pnpm docker:logs          # follow Compose logs
pnpm docker:down          # stop Postgres/Redis
pnpm lint
pnpm typecheck
pnpm test                 # API Vitest uses doculens_test (see package script DATABASE_URL)
pnpm db:migrate:test      # apply migrations to the test database
pnpm db:studio
```

## How it works

1. **Register / login** — session cookie `doculens_session` (HttpOnly, SameSite=Lax; Secure in production). Server stores SHA-256(token) only.
2. **Upload a PDF** — browser streams multipart to Express (max 20 MiB by default). Bytes go to private R2 under `users/{userId}/documents/{documentId}/versions/{versionId}.pdf`. Upload alone does **not** change `activeVersionId`.
3. **Ingest asynchronously** — BullMQ job downloads the object, extracts page text, chunks, embeds, writes `DocumentChunk` rows, marks the version `READY`, then may set `activeVersionId`.
4. **Replace a version** — a new version is stored and ingested. A failed replacement leaves the previous active version usable for chat.
5. **Ask a question** — embed the question, retrieve ownership- and active-version-scoped chunks, generate a grounded JSON answer, validate citation IDs, re-check source freshness under document row locks, then persist the user/assistant pair.
6. **Delete** — soft delete hides the document, clears `activeVersionId`, deletes chunks, and enqueues durable R2 cleanup jobs in Postgres.

## Project structure

```text
doculens/
├── apps/
│   ├── web/                 # Next.js UI (auth, documents, chat)
│   └── api/                 # Express API, workers, Prisma
├── packages/shared/         # Shared Zod contracts
├── infrastructure/docker/   # Postgres init (vector + test DB)
├── docs/architecture.md
├── docker-compose.yml
└── .env.example
```

## Limitations

- No OCR: image-only / scanned PDFs fail with `NO_EXTRACTABLE_TEXT`.
- Table layout and complex PDF structure are not specially modeled; chunking is page-contained character windows.
- Chat is non-streaming so validation and freshness can finish before the client sees an answer.
- Conversation turns do not send prior message history to the model (each question is answered from retrieval alone).
- Retrieved evidence is currently truncated before being sent to the chat model, which can hide relevant information later in a retrieved chunk.
- Prompt-injection mitigations reduce risk but cannot fully control a third-party model.
- If Redis is down at enqueue time, the PDF stays `STORED` / `NOT_STARTED` until the Postgres reconciler re-enqueues it.
- Playwright is present in the web package; end-to-end browser coverage is not the primary test suite (API Vitest is).

## AI-assisted development

- **Cursor Agent** assisted with implementation, tests, and refactors. Architecture and product decisions were mine.
- Generated code was reviewed, tested, and corrected rather than accepted blindly.

**Project rules:** Cursor rules used during development live in [`.cursor/rules/`](.cursor/rules/) (`typescript`, `api-security`, `database-prisma`, `backend-architecture`, `testing`, `frontend`).


**Example of a mistake caught during review:** An early upload failure-handling path could race with a successful storage operation and incorrectly mark an already-stored version as failed or schedule its object for deletion. By reviewing identified that the state transition was not atomic. The fix used conditional database updates so failure handling could only transition a version from the expected `PENDING` state. Separately, ingestion attempt fencing prevents stale workers from publishing results or failing a version after a newer attempt takes ownership.

## Hardest engineering decision

Keeping **usable chat** aligned with **what was actually ingested**, under concurrent uploads and deletes.

A new PDF version must not become the RAG source until ingestion succeeds. Chat must not persist an answer if the document’s active version flips or the document is deleted while the model is still generating. The design uses three pieces together:

1. `Document.activeVersionId` — RAG pointer, set only after a successful `READY` publish (and never by upload alone).
2. A **source snapshot** of `{documentId, versionId}` captured from retrieval for that answer.
3. A short DB transaction that `SELECT … FOR UPDATE`s those document rows, revalidates the snapshot, then inserts the message pair—or rolls back with `SOURCES_STALE`.

Tradeoff: more coordination and a bounded generate/persist retry, in exchange for not returning “successful” answers against superseded or deleted sources. Details: [docs/architecture.md](docs/architecture.md).
