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

Taking: #1 (10 parallel requests), #4 Idempotency-Key, #5 error filter + request id, #6 EXPLAIN ANALYZE, #10 Terminus
health + shutdown, #11 cursor pagination, Bull Board.
Not taking: Prisma extension for `businessId` (stays as a story about trade-offs), #7 Stripe (no Stripe in Georgia;
the Paddle webhook comes with E11), #8 refresh tokens, #9 zero-downtime migration (when a real rename comes).

## Tasks

Each task = one session, one branch, a few files, a check. Order is by value; tasks are independent unless noted.

### S1 Ten parallel requests for one slot

- Files: `test/appointments.int-spec.ts` (the test at «gives one booking and one 409 …»).
- Do: 10 simultaneous POSTs → exactly one 201 and nine 409 `notFree`; one row in the database.
- Check: `npm run test:int -- appointments`. Story: constraint vs check-in-code vs `SELECT … FOR UPDATE`.

### S2 Idempotency-Key — storage

- Files: `prisma/schema.prisma`, a new migration, `src/idempotency/` (service + spec).
- Do: table `IdempotencyKey` (`businessId`, `key`, `bodyHash`, `status`, `response` json, `createdAt`), unique
  `(businessId, key)`; service `run(key, body, fn)`: first call runs `fn` and stores the response; same key + same
  body → stored response; same key + other body → 422; row expires after 24 h (cleanup in the existing job).
  Concurrent same-key calls: the second waits or gets 409 «in progress» (decide in the task, write why).
- Check: unit spec of the service + an int spec for the unique race.

### S3 Idempotency-Key — wire into booking

- Depends on S2. Files: `src/appointments/appointments.controller.ts`, `src/public-booking/public-booking.controller.ts`,
  their schema/swagger, `test/` new spec.
- Do: optional `Idempotency-Key` header on `POST appointments` and `POST public/businesses/:slug/bookings`
  (public: key scoped by business; the business-side one by `businessId`). Document the header in Swagger.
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

### S6 Index measurements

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

- Files: `package.json`, `src/app.module.ts` or a new `src/admin/` module, `docs/notifications.md`.
- Do: mount Bull Board for the notifications queue. It must not be reachable by the public: decide in the task
  (a separate port / behind Caddy basic auth / only in development) and document it. Failed jobs visible.
- Check: a failing job shows in the board locally; unauthenticated request in production config is refused.

### S10 Cursor pagination

- Files: `src/appointments/appointments.service.ts` + controller + schema (list endpoint), `src/common/` cursor helper (+ spec).
- Do: `?cursor=&limit=` with `limit` capped; order `(startsAt, id)` (already in the query); response
  `{ items, nextCursor }`; opaque cursor. Check with the front first: a change of the list's shape breaks the
  generated client — add the cursor as optional and keep old callers working, or coordinate a front task.
- Check: int test over 3 pages with equal `startsAt` — no gaps, no repeats.

## Order

S1 → S2 → S3 (the best story), S4 → S5, S6, S7 → S8, S9, S10. Stories to rehearse are in the user's list (item «Расскажешь»).
