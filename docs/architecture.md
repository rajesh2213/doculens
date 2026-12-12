# DocuLens architecture

This note explains how the implemented system fits together and why a few correctness-sensitive choices were made. It describes what is in the repo today—not a target platform design.

## High-level architecture

```mermaid
flowchart LR
  Browser["Next.js web app"]
  API["Express API"]
  PG[("PostgreSQL + pgvector")]
  Redis[("Redis + BullMQ")]
  R2["Private R2 bucket"]
  OAI["OpenAI embeddings + chat"]

  Browser -->|"cookie session + multipart"| API
  API --> PG
  API --> Redis
  API --> R2
  API --> OAI
  Redis -->|"job workers"| API
```

The API process serves HTTP and, in normal `pnpm dev` / `pnpm start` setups, also runs the ingestion and storage-cleanup workers in-process. An optional dedicated worker entrypoint exists: `pnpm --filter @doculens/api worker`.

## Main workflows

### Authentication and ownership

Users register and log in with email/password (Argon2id). The server issues an opaque session token in an HttpOnly cookie and stores only `SHA-256(token)` in Postgres. Mutating `/api/*` routes require `Origin` (or matching `Referer`) equal to `WEB_URL`. Document, version, and chunk queries are scoped to the authenticated `userId`. Conversations are accessed through conversation ownership, and messages through their owning conversation.

### Upload and private storage

Uploads are backend-proxied: browser → Express (Busboy) → private R2. Object keys are server-controlled (`users/{userId}/documents/{documentId}/versions/{versionId}.pdf`). Size and `%PDF-` magic-byte checks apply; `Content-Type` is not trusted. `storageStatus` and `ingestionStatus` are separate enums so “bytes are safe in R2” is not confused with “ready for RAG.”

### Asynchronous ingestion

After `STORED`, the API enqueues BullMQ job `ingest-{versionId}`. The worker claims the version with an `ingestionAttemptId` fencing token, downloads bytes from R2, extracts text with `pdfjs-dist`, chunks within page boundaries, embeds via OpenAI, writes `DocumentChunk` rows, and marks `READY` only if the attempt token still matches. A Postgres reconciler (`FOR UPDATE SKIP LOCKED`) re-enqueues `NOT_STARTED` or expired `PROCESSING` work if Redis enqueue failed or a worker died.

### Retrieval and grounded chat

Questions are embedded and searched with SQL that requires caller ownership, non-deleted documents, `activeVersionId = chunk.versionId`, and READY/STORED versions. The server assigns citation indexes to retrieved chunks, prompts the chat model with delimited untrusted evidence, validates returned citation IDs against that map, and refuses to return a grounded factual answer when no valid server-approved citation sources remain. Document-scoped conversations always retrieve that document; request `documentIds` cannot widen the scope.

### Version replacement and activation

Replacement creates a new version without clearing the previous active pointer. Activation updates `activeVersionId` only when publish succeeds, the document is not deleted, and a newer active version is not already in place. Failed replacement ingestion leaves the prior active version queryable.

### Deletion and cleanup

Soft delete sets `deletedAt`, nulls `activeVersionId`, deletes chunks, and inserts `StorageCleanupJob` rows. Cleanup workers claim jobs with `FOR UPDATE SKIP LOCKED` and delete R2 objects with retries. Redis is a wake signal, not the source of truth for cleanup.

## Important decisions and tradeoffs

| Decision | Why | Tradeoff |
|----------|-----|----------|
| DB-backed opaque sessions (not JWTs) | Revocation is a row delete; no long-lived bearer tokens in the browser | Extra DB read per authenticated request |
| Private R2 + server-side keys | Clients never write arbitrary object keys; downloads use short-lived presigned GETs | Upload path depends on API availability and R2 config |
| Postgres cleanup outbox | Deletion remains durable if Redis/workers restart | Dual-write complexity vs “delete in R2 during the HTTP request” |
| Async ingestion + attempt fencing | Upload latency stays low; stale workers cannot fail/publish after a newer claim | Operational surface: leases, reconcile loop, BullMQ |
| Activate only after `READY` | Users keep chatting against the last good version during a bad replacement | UI must show storage vs indexing status separately |
| Ownership- and active-version-scoped retrieval | Deleted/superseded chunks cannot answer new questions | Historical citations may point at non-active versions (by design) |
| Server-controlled citations | Model cannot invent document/version/page metadata | Answers without valid citation IDs become insufficient-evidence |
| Freshness re-check under `FOR UPDATE` before persist | Prevents persisting answers after supersession/deletion mid-generation | Short lock + possible one bounded regenerate/persist retry |
| Prompt-injection defenses (system/user split, untrusted delimiters, no tools, allowlisted citations) | Treat PDF text as data | Cannot fully bind a third-party model |

## Security and reliability (what exists)

- Argon2id passwords; opaque sessions; Origin checks on mutations; rate limits on auth, upload, and chat
- Per-user document isolation in repositories and retrieval SQL
- Upload size cap (`MAX_UPLOAD_BYTES`) and PDF magic-byte gate
- Private bucket; no public object ACLs in the app path
- Soft delete + durable cleanup with retries
- Citation allowlisting and insufficient-evidence fallback when grounding fails
- Source snapshot freshness locked with document rows at persist time
- Ingestion fencing and reconciliation for crashed or duplicate workers

These reduce common failure and abuse modes; they do not make the system “secure by default” against every threat (including a misbehaving model or compromised API keys).

## Hardest engineering decision

I spent the most design attention on **active-version semantics vs chat freshness**.

Product-wise, people expect the last successfully indexed PDF to keep answering questions while a replacement is still uploading or failing. That forces `activeVersionId` to mean “RAG-ready,” not “latest upload.” Once chat exists, a second problem appears: generation takes longer than a single DB round-trip, so a version can be replaced or a document deleted after retrieval but before messages are written.

The fix I settled on is intentionally boring: retrieve and call the model **without** holding document locks, then in one short transaction lock the involved `Document` rows (sorted ids), confirm the snapshot is still active/READY/not deleted, and only then insert the user and assistant rows. If that check fails, retry generate+persist once; if it still fails, return `SOURCES_STALE` and store nothing. That costs coordination and a possible extra LLM call, but it avoids confident answers that no longer match the library the user thinks they are chatting with.

## Known limitations and next improvements

**Current limitations**

- No OCR; weak table understanding; character-based chunking approximates tokens
- Non-streaming chat; no multi-turn model memory
- Prompt-injection controls are mitigations, not guarantees
- Residual orphan risk if DB and R2 fail in awkward combinations during upload recovery
- Local Docker Postgres on `5432` can collide with an already-installed Postgres on the host

**Reasonable next steps**

- Bounded conversation history in the prompt
- Streaming after persist, or stream with a clear “pending validation” state
- Stronger PDF/table extraction where quality matters
- Idempotency keys for chat POSTs to reduce duplicate turns on client retry
