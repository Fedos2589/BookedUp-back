# The business's contacts for clients (phone, Telegram) — back — Implementation Plan

> **For the executor (Sonnet):** one task = one fresh session (`/clear` between tasks). Work inline,
> no subagents. Read this repo's AGENTS.md and the files the task names. If it turns out bigger, stop
> and say so. Tick the box when the check passes, commit, don't push.

**Status:** planned 2026-12-14.

**Spec:** the design epic's last item — `~/work/BookedUp-front/docs/plans/2026-12-01-design-book.md`,
item 13: «Онлайн-запись недоступна. Позвоните в бизнес» has no phone to call. Today a business has no
contacts at all. The owner asked (2026-12-14) for a phone **and** a Telegram, so a client can call or
write. The front's plan: `~/work/BookedUp-front/docs/plans/2026-12-14-business-contacts-front.md`
(P1–P2 wait for this).

**Branch:** `feat/business-contacts` from `main`, one PR, reviewed by Opus on its own diff.

## Decisions

1. `Business.phone` — `String?`, E.164, `null` = not given. A CHECK `businesses_phone` with the same
   pattern as `clients_phone` (a looser one in zod would be a 500 in the database).
2. `Business.telegram` — `String?`, a Telegram username **without** `@`: a letter, then letters, digits
   or `_`, 5–32 in all (`^[A-Za-z][A-Za-z0-9_]{4,31}$`), `null` = not given. A CHECK `businesses_telegram`
   with the same pattern. The link is the front's business (`https://t.me/<telegram>`). Not derived from
   the phone: a phone is not always on Telegram, and the owner may give a different account.
3. Existing businesses: both `null`.
4. Set by the owner or an admin, both at once: `PUT /businesses/:businessId/contacts`, body
   `{ phone: string | null, telegram: string | null }` (`null` removes one), policy `manageSettings`,
   answers `memberBusinessSchema` — the same shape as `PUT …/reminders`. The back takes the username as
   is; stripping `@` or `t.me/` from what the owner pasted is the front's form.
5. `businessSchema` (sign-up, `GET /me`, `GET /businesses/:id`) gets `phone` and `telegram`, so the
   cabinet reads them with the other facts.
6. `publicBusinessSchema` gets `phone` and `telegram` — public on purpose: the owner gives them for
   clients.

## Tasks

### - [ ] B1: the fields and setting them

**Files:** `prisma/schema.prisma`, a new migration in `prisma/migrations/`, `src/business/business.schema.ts`,
`src/business/business.controller.ts`, `src/business/business.service.ts`, `test/reminder-settings.int-spec.ts`
(read as the pattern), new `test/business-contacts.int-spec.ts`.

- `phone String?` and `telegram String?` on `Business`, each with a `///` comment (decisions 1, 2); the
  migration adds both columns and both CHECKs. For the phone reuse `clientPhone` from
  `src/clients/clients.schema.ts`, don't copy it; the username schema goes next to it in `business.schema.ts`
  with a comment that the CHECK holds the same pattern.
- `businessSchema` + `businessSelect`: `phone`, `telegram`.
  `setContactsSchema = z.object({ phone: clientPhone.nullable(), telegram: telegramUsername.nullable() })`.
- `PUT contacts` next to `PUT reminders`, the same decorators and Swagger responses.
- Test: owner and admin set and clear both; a master gets 403; `+7123`, `89161234567`, `@name`, `abc`,
  `1name_x` → 400; `GET /me` shows both.

**Check:** `npm run typecheck && npm run lint && npm test -- business-contacts reminder-settings`. Commit
`feat(business): a phone and a Telegram for clients`.

### - [ ] B2: the contacts in the public answer

**Files:** `src/public-booking/public-booking.schema.ts`, `src/public-booking/public-booking.service.ts`,
`test/public-booking.int-spec.ts`.

- `publicBusinessSchema`: `phone: z.string().nullable().describe('E.164; what a visitor may call, null when not given')`,
  `telegram: z.string().nullable().describe('Telegram username without @; null when not given')`.
- The service selects and returns them.
- Test: the public business returns both when set and `null` when not.

**Check:** `npm run typecheck && npm run lint && npm test -- public-booking`, then the whole `npm test`. Commit
`feat(public-booking): the business's contacts`. **After B2:** push `feat/business-contacts`, open the PR; once it
is merged and running locally, the front runs `npm run api:generate` (its P1).
