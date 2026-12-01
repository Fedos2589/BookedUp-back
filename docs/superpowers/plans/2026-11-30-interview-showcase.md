# Interview showcase — common plan (back)

**Goal:** a short series of back-end tasks, each one a story the user can tell in a full-stack interview. Not a product
epic: nothing here blocks E11/E14.

Source: the user's list of 12 ideas (2026-11-30). Checked against the code the same day.

## What is already done (don't redo, but know the story)

- **Double booking:** `appointments_no_overlap` (`EXCLUDE USING gist`, `tstzrange`, `WHERE status <> 'CANCELLED'`) in
  `prisma/migrations/20261116060000_appointments`; 23P01 → 409 `notFree` (`src/prisma/unique-violation.ts`).
- **Multi-tenancy:** `businessId` from the URL, guard checks membership, every query filters by it by hand (no Prisma
  extension — a conscious trade-off: simple and explicit, but a forgotten `where` is a leak). 404 for a foreign business.
- **Reminders:** outbox + a 30 s BullMQ job (`NOTIFICATIONS_WORKER`), retries in `dispatcher.service.ts`. Not per-booking
  delayed jobs — outbox in the booking transaction can't lose an event.
- **Sessions:** server-side sessions in Postgres, not JWT — so «refresh tokens with rotation» does not apply.
- **Docker, CI, deploy, backups:** done (E21). **Indexes:** exist, never measured.

## Decisions (2026-11-30, the user's, don't re-ask)

Taking: #1 (10 parallel requests), #4 Idempotency-Key, #5 error filter + request id, #10 Terminus
health + shutdown, #11 cursor pagination, Bull Board.
Not taking: #6 EXPLAIN ANALYZE (S6, skipped 2026-12-01), Prisma extension for `businessId` (stays as a story about trade-offs), #7 Stripe (no Stripe in Georgia;
the Paddle webhook comes with E11), #8 refresh tokens, #9 zero-downtime migration (when a real rename comes).

## Tasks

Each task = one session, one branch, a few files, a check. Order is by value; tasks are independent unless noted.

### S1 Ten parallel requests for one slot

- Files: `test/appointments.int-spec.ts` (the test at «gives one booking and one 409 …»).
- Do: 10 simultaneous POSTs → exactly one 201 and nine 409 `notFree`; one row in the database.
- Check: `npm run test:int -- appointments`. Story: constraint vs check-in-code vs `SELECT … FOR UPDATE`.

### S2 Idempotency-Key — storage

- Files: `prisma/schema.prisma`, a new migration, `src/idempotency/` (service + spec).
- Do: table `IdempotencyKey` (`businessId`, `key`, `bodyHash`, `response` json, `createdAt`), unique
  `(businessId, key)`; service `run(tx, key, body, fn)` works inside the caller's transaction (the booking's one in
  `take`), not its own: first call runs `fn` and stores the response; same key + same body → stored response; same
  key + other body → 422; row expires after 24 h (cleanup in the existing job).
- Concurrent same-key calls (decided 2026-12-01): **the second waits, and Postgres does the waiting.** The key row is
  inserted first in the booking transaction with `INSERT … ON CONFLICT (businessId, key) DO NOTHING RETURNING`
  (`$queryRaw`: a unique violation would abort the transaction, `ON CONFLICT` does not). A second insert of the same
  key blocks on the unique index until the first transaction ends: commit → it reads the stored response and returns
  it (a double click gets the same 201 twice); rollback → it runs itself. Key, booking and response commit together,
  so there is no `IN_PROGRESS` status, no stuck keys after a crash, no window between booking and stored response.
  `SET LOCAL lock_timeout` (3 s: it must stay under the 5 s of Prisma's interactive transaction) bounds the wait; on timeout → 409 `inProgress` with `Retry-After`.
  Not «409 in progress at once» (Stripe-style): it needs a separate commit of an `IN_PROGRESS` row, cleanup of stuck
  ones, and shows an error on a double click.
- Check: unit spec of the service + an int spec for the race: two concurrent calls with one key → one booking, both
  get the same response.

### S3 Idempotency-Key — wire into booking

- Depends on S2. Files: `src/appointments/appointments.controller.ts` + `appointments.service.ts` (`take`),
  `src/public-booking/public-booking.controller.ts` + its service, their schema/swagger, `test/` new spec.
- Do: optional `Idempotency-Key` header (length-capped) on `POST appointments` and
  `POST public/businesses/:slug/bookings` (public: key scoped by business; the business-side one by `businessId`). The
  controller passes the key down; the service calls `run(tx, …)` inside the booking transaction (see S2). Document
  the header in Swagger, and 409 `inProgress`.
- If the public booking does not go through `take`'s transaction, and wiring it in grows the task — stop and split
  (business side first, public second).
- Check: int tests — double click gives one booking and the same response; retry after a «lost» response; same key,
  other body → 422. `npm run test:int`.

### S4 One error format + Prisma mapping

- Files: `src/common/` new `all-exceptions.filter.ts` (+ spec), `src/app.module.ts` (`APP_FILTER`).
- Do: one body for every error (`statusCode`, `code`, `message`); P2002 → 409, P2025 → 404, unknown → 500 without
  leaking the message. Keep the existing `code` values (`notFree`, …) — the front depends on them
  (`back-api-contract` skill).
- Check: filter spec per case; `npm run test:int` stays green.

### S5 Request id in every log line

- Files: `src/logging.ts`, `src/logging.spec.ts`, the filter from S4 (return the id in the error body / header).
- Do: `genReqId` takes `X-Request-Id` or makes a UUID, sets the response header; pino-http puts it on each line.
- Check: spec on the options; hit `/health` and see the same id in header and log.

### S6 Index measurements — SKIPPED (2026-12-01, the user's decision)

Not doing it: no product need at this scale (thousands of rows, not 100k), and a lot of effort for the story alone.
Don't pick it up again unless a real slow query shows up.

- Files: new `docs/performance.md`; a migration only if a measurement shows a missing index.
- Do: seed ~100k appointments in a scratch database; `EXPLAIN (ANALYZE, BUFFERS)` for (a) master's week schedule,
  (b) a client's bookings, (c) one more from the real controllers; before/after; note column order and a case where the
  planner ignores an index.
- Check: the doc has the plans and the numbers; migration (if any) applies on a clean database.

### S7 Health with Postgres and Redis

- Files: `package.json` (`@nestjs/terminus`), `src/health/` (module + controller + spec), `deploy/smoke.sh` if it uses `/health`.
- Do: `/health` checks Postgres and Redis, 503 when either is down; keep `@Public()`; Swagger-typed response.
- Check: int test with Postgres up; unit test with a failing indicator → 503.

### S8 Graceful shutdown

- Files: `src/main.ts`, `src/notifications/notifications.processor.ts`, a note in `docs/deploy.md`.
- Do: confirm on SIGTERM the worker finishes the current job, then the queue, Redis and Prisma close; write a test or a
  scripted check; fix what leaks.
- Check: start the app, `kill -TERM`, process exits 0 with no open-handle warnings.

### S9 Bull Board

- Files: `package.json` (`@bull-board/api`, `@bull-board/express`), `src/main.ts` (or a small `src/admin/` it calls),
  `src/config/env.ts` + `.env.example` (`ADMIN_PORT`), `deploy/compose.yml`, `docs/notifications.md`, `docs/deploy.md`.
- Do (decided 2026-12-01): **a separate port, not reachable from the internet, opened through an SSH tunnel.** A
  second small HTTP server with Bull Board on `ADMIN_PORT` for the notifications queue; in `deploy/compose.yml` the port
  is published on `127.0.0.1` of the host only; to look: `ssh -L 3001:localhost:3001 <server>`. The main port has no
  board, so Caddy (`/api/*`) can't reach it. Why: protection by the network — no password to leak, and no need to
  bypass our session guard and CSRF (`@bull-board/nestjs` is express middleware, Nest guards don't cover it, and the
  board has retry/clean buttons that change data). Not Caddy `basic_auth` (only if the board is wanted from a phone
  without SSH); not «only in development» (the board is for production). Failed jobs visible.
- Check: a failing job shows in the board locally; `/api/admin/queues` on the main port → 404; the port is not
  published beyond `127.0.0.1` in `deploy/compose.yml`.

### S10 Cursor pagination

- Endpoint (decided 2026-12-01): **`GET clients/:clientId/appointments`** (the client's history), not
  `GET appointments`: that one is the calendar's `from..to` range (`useCalendarData`, `BookingModal`, `useMoveBooking`
  on the front) and needs the whole week at once — paging it would only break the calendar. The history is already
  `{ items, total }`, newest first `(startsAt desc, id desc)`, offset-paged, and the front reads it with
  `useInfiniteQuery` and `offset += limit` (`src/pages/clients/useClientHistory.ts`). Offset is really wrong here: a new
  booking at the top shifts the pages, and the feed shows repeats.
- Files: `src/clients/clients.service.ts` (`appointments`), `src/clients/clients.controller.ts`,
  `src/clients/client-appointments.schema.ts` + the paging query schema, `src/common/` cursor helper (+ spec).
- Do: optional `cursor` in the query, `nextCursor` in the response (opaque, encodes `(startsAt, id)` of the last
  row; keyset `where` on the pair in the same order as `orderBy`); `limit` stays capped. **No breaking change:**
  `offset` and `total` stay for now, the old client works as before, the generated type just gains a field.
- Front follow-up (BookedUp-front, a separate small task): in `useClientHistory.ts` `initialPageParam: undefined`,
  `getNextPageParam: (last) => last.nextCursor`, query by `cursor`. After it lands — a back task removes `offset`.
- Check: int test over 3 pages with equal `startsAt` — no gaps, no repeats; and a booking added between page 1 and
  page 2 does not repeat a row on page 2.

## Order

S1 → S2 → S3 (the best story), S4 → S5, S7 → S8, S9, S10. Stories to rehearse are in the user's list (item «Расскажешь»).
