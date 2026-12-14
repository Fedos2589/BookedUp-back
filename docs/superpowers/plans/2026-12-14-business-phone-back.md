# The business's phone for clients — back — Implementation Plan

> **For the executor (Sonnet):** one task = one fresh session (`/clear` between tasks). Work inline,
> no subagents. Read this repo's AGENTS.md and the files the task names. If it turns out bigger, stop
> and say so. Tick the box when the check passes, commit, don't push.

**Status:** planned 2026-12-14.

**Spec:** the design epic's last item — `~/work/BookedUp-front/docs/plans/2026-12-01-design-book.md`,
item 13: «Онлайн-запись недоступна. Позвоните в бизнес» has no phone to call. Today a business has no
phone at all. The front's plan: `~/work/BookedUp-front/docs/plans/2026-12-14-business-phone-front.md`
(P1–P2 wait for this).

**Branch:** `feat/business-phone` from `main`, one PR, reviewed by Opus on its own diff.

## Decisions

1. `Business.phone` — `String?`, E.164, `null` = not given. A CHECK with the same pattern as
   `clients_phone` (a looser one in zod would be a 500 in the database). Existing businesses: `null`.
2. Set by the owner or an admin: `PUT /businesses/:businessId/phone`, body `{ phone: string | null }`
   (`null` removes it), policy `manageSettings`, answers `memberBusinessSchema` — the same shape as
   `PUT …/reminders`.
3. `businessSchema` (sign-up, `GET /me`, `GET /businesses/:id`) gets `phone: string | null`, so the
   cabinet reads it with the other facts.
4. `publicBusinessSchema` gets `phone: string | null` — what a visitor may call. Public on purpose:
   the owner gives it for clients.

## Tasks

### - [ ] B1: the field and setting it

**Files:** `prisma/schema.prisma`, a new migration in `prisma/migrations/`, `src/business/business.schema.ts`,
`src/business/business.controller.ts`, `src/business/business.service.ts`, `test/reminder-settings.int-spec.ts`
(read as the pattern), new `test/business-phone.int-spec.ts`.

- `phone String?` on `Business` with a `///` comment (E.164, for clients; null = not given); the migration
  adds the column and the CHECK `businesses_phone` (the regex of `clientPhone` in
  `src/clients/clients.schema.ts`; reuse that zod schema, don't copy it).
- `businessSchema` + `businessSelect`: `phone`. `setPhoneSchema = z.object({ phone: clientPhone.nullable() })`.
- `PUT phone` next to `PUT reminders`, the same decorators and Swagger responses (400 «Not a phone number
  in the international format»).
- Test: owner and admin set and clear it; a master gets 403; `+7123` and `89161234567` → 400; `GET /me`
  shows the phone.

**Check:** `npm run typecheck && npm run lint && npm test -- business-phone reminder-settings`. Commit
`feat(business): a phone for clients`.

### - [ ] B2: the phone in the public answer

**Files:** `src/public-booking/public-booking.schema.ts`, `src/public-booking/public-booking.service.ts`,
`test/public-booking.int-spec.ts`.

- `publicBusinessSchema`: `phone: z.string().nullable().describe('E.164; what a visitor may call, null when not given')`.
- The service selects and returns it.
- Test: `GET` the public business returns `phone` when set and `null` when not.

**Check:** `npm run typecheck && npm run lint && npm test -- public-booking`, then the whole `npm test`. Commit
`feat(public-booking): the business's phone`. **After B2:** push `feat/business-phone`, open the PR; once it is
merged and running locally, the front runs `npm run api:generate` (its P1).
