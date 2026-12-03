# The client card says whether the client is on Telegram — Implementation Plan

> **For the executor (Sonnet):** one fresh session, inline, no subagents. Read this repo's AGENTS.md
> and the files named. If it turns out bigger, stop and say so. Tick the box when the check passes,
> commit, don't push.

**Status:** planned 2026-12-03.

**Spec:** `~/work/BookedUp-front/docs/plans/2026-12-03-design-cabinet.md`, item 9 — the cabinet's
client card gets «Написать в Telegram» → `t.me/<username>`, or `t.me/+<phone>` when there is no
username; not shown for a client not on Telegram. The front's C22 waits for this.

**Branch** `feat/client-telegram` from `main`, one PR.

## Decisions

- **Scope is the business**: a client counts as «on Telegram» for a business only when they have a
  `TELEGRAM` `ClientChannel` **in that business** (they turned on reminders there, through the bot).
  Not from the phone sign-in (`ClientLogin`/`ClientSession`): that is per phone across all businesses,
  and would tell business B that a person uses Telegram because they signed in at business A.
- The username is what Telegram sends as `from.username` (optional) when the channel is connected
  (`/start <token>` in `telegram-updates.service.ts` → `connect`). Stored on the channel.

### - [ ] T1: username on the Telegram channel, `telegram` in the client card

**Files:** `prisma/schema.prisma` (`ClientChannel.username String?` — «Telegram @username without
the @, when the person has one; only for TELEGRAM») + a migration; `src/notifications/
telegram-updates.service.ts` (parse `from.username` — `z.string().max(32).optional()` — and pass it
to `connect`; set it on the channel it creates/re-enables); `src/clients/clients.schema.ts`,
`clients.service.ts` (card); tests next to them (unit + the existing integration tests of the card
and of `/start`).

- Card answer gains `telegram: { username: string | null } | null` — non-null when the client has a
  `TELEGRAM` channel in this business that is not switched off; `username` from the newest such one.
  `.describe()` it for Swagger (the front generates from it).
- A person who reconnects with a changed username updates it; no username → `null`.
- Tests: card without a channel → `telegram: null`; with one with username `ira_q` → `{ username:
'ira_q' }`; switched-off channel → `null`; `/start` with `from.username` stores it.

**Check:** `npm run test && npm run test:int` (whatever this repo's AGENTS.md lists for a schema
change); Swagger shows the field. Commit `feat(clients): the card says whether the client is on
Telegram`.
