# E11 BookedUp subscription — back — Implementation Plan

> **For the executor (Sonnet):** one task = one fresh session (`/clear` between tasks). Work inline,
> no subagents. Read only the files the task names, AGENTS.md and the skills it names. If the task
> turns out bigger than described, stop and say so — it gets split, not pushed through. Tick the task's
> box when its check passes, commit, don't push.

**Goal:** an owner pays for Starter / Pro / Advanced through Paddle after a 14-day trial; without a live
subscription the business takes no new bookings, but keeps everything it has.

**Common plan:** [2026-11-25-e11-subscription.md](2026-11-25-e11-subscription.md) (provider choice, decisions).
**Front:** `~/work/BookedUp-front/docs/plans/2026-12-22-e11-subscription-front.md` (tasks F1–F5, after B4–B7c).

Ветка эпика: epic/e11-billing (from `main`; batches `batch/e11-billing-<N>` are reviewed by Opus and merged into it).

Скоп прогона: B1, B2a, B2b, B3, B4, B5, B6, B7a, B7b, B7c (B8 — separately, with the user).

## Decisions (2026-12-22, the user's — don't re-ask)

1. **Trial is BookedUp's, without a card:** 14 days from the business's creation. Paddle prices carry **no**
   trial (B8 removes the 7-day trial created in the sandbox catalog). After the trial the owner subscribes and
   pays at once.
2. **Plans differ only by the number of active masters** (`Staff` with `archivedAt = null`): Starter 1, Pro 5,
   Advanced unlimited. Trial and exempt: unlimited. Prices: USD 10/100, 40/400, 120/1200 (month/year) with
   overrides GB, IE, AU, TH — already in the Paddle sandbox (IDs in B2a's `.env.example`).
3. **No live subscription → no new bookings anywhere**: cabinet (`create`, `walkIn`) and the public page.
   Moving and cancelling existing bookings, schedule, clients, team — all keep working. Over-limit masters
   after a downgrade stay; only adding (create or un-archive) is refused.
4. **Businesses created before billing launches are free forever** (`billing_exempt = true`, set by the B1
   migration for every existing row).

## Planning decisions (Opus, 2026-12-22)

- **Access rule** (one pure function, `src/billing/access.ts`):
  exempt → `exempt`, books, no limit · a subscription in `ACTIVE`/`TRIALING` → `active`, books, plan limit ·
  `PAST_DUE` → `pastDue`, books, plan limit (Paddle is retrying the card) · otherwise `now < trialEndsAt` →
  `trial`, books, no limit · otherwise `expired`, doesn't book, `staffLimit: null` (masters can still be added —
  only bookings are refused; decision 3). `PAUSED`/`CANCELED` rows count as none.
- **Checkout is created by the back** (`POST …/billing/checkout` → Paddle transaction with
  `custom_data.businessId`); the front opens `Paddle.Checkout.open({ transactionId })`. Only the owner can start one.
  The client token is public, so someone can open a Paddle checkout by hand with any `customData.businessId`:
  the back signs the id (`custom_data.sig`, HMAC with the webhook secret), and the webhook takes a new subscription
  only with that signature; a saved one is found by its Paddle id. (Review of PR #99.)
- **The portal link does not sign in** (review of PR #99): Paddle ties a payment to the customer of the email typed in
  the checkout, unverified, so an authenticated session could open somebody else's portal. `PADDLE_PORTAL_URL` (the
  eleventh variable) is the account's sign-in page; `POST …/billing/portal` returns it without calling Paddle.
- **Paddle off = gate off.** Without the `PADDLE_*` env vars every business books (local dev, and a production
  deploy before the live account is verified). `PADDLE_ENVIRONMENT` is required whenever the key is set — never
  defaulted.
- **Webhooks are idempotent by order:** a subscription row keeps the `occurred_at` of the last event applied;
  an event not newer than it is ignored (a repeat, or one that arrived late). No event table.
- **Who:** `GET …/billing` — any member (the front shows the banner to everyone). Checkout, plan change,
  portal — the new ability `manageBilling`, **owner only**.
- **Errors:** `402` with `code: 'subscriptionRequired'` (a booking) or `code: 'staffLimit'` (a master over
  the plan), schema in `src/common/api-errors.ts`, in Swagger on those routes.
- `PaymentProvider` interface (as `Channel` in notifications); the only implementation is Paddle, through
  `@paddle/paddle-node-sdk`.

## Global constraints

- `businessId` in every `where` of the new tables (AGENTS.md rule 1); every string in a zod request schema
  has `.max()`.
- Env through `ConfigService<Env, true>` only; new vars in `src/config/env.ts` **and** `.env.example`.
- The API key and webhook secret never leave the back. The client token (`test_…`/`live_…`) is public by
  design and goes to the front in `GET …/billing`.
- Logs: `logger.warn({ err: error }, …)`.
- Int tests: unique values (email, slug, Paddle ids) from `randomUUID()`, not from the clock.
- Int tests that need Paddle **on** set `PADDLE_*` (test `pri_…` ids, a secret) in `beforeAll`, before `createTestApp`,
  as `test/telegram-updates.int-spec.ts` does with its env. The env is read on import, once per file, so
  «Paddle off» cases live in their own file `test/paddle-off.int-spec.ts` (B3 creates it, B4 and B7 add to it).

## Review focus

1. A webhook for a subscription created from the Paddle dashboard (no `custom_data.businessId`) — 200, warn,
   no row, not a 500 that Paddle retries forever.
2. Two owners' tabs pressing «Subscribe» at once — the second checkout is refused (409) only once the first
   subscription exists; two paid subscriptions are possible in the race. Accepted: the second can be cancelled
   in the portal; note it in `docs/billing.md`.
3. A downgrade Pro → Starter with 3 masters — nothing is archived, adding a 4th or un-archiving is 402.
4. The trial boundary on the business's clock is irrelevant: `trialEndsAt` is an instant (UTC), compared with
   `now`.
5. An event for a price not in env (a test price made in the dashboard) — warn, ignored, 200.

---

## Tasks

### - [x] B1: data model and the access rule

**Files:** `prisma/schema.prisma`, new migration `prisma/migrations/20261222120000_billing/migration.sql`
(generated by `prisma migrate dev --create-only`, then edited), new `src/billing/access.ts`,
`src/billing/access.spec.ts`, `test/schema.int-spec.ts` (if it lists tables/constraints). Skill `back-prisma`.

- `Business`: `trialEndsAt DateTime @default(dbgenerated("now() + interval '14 days'")) @map("trial_ends_at")
@db.Timestamptz(3)` (Prisma may see drift in the default's rendering: after the migration run
  `npx prisma migrate dev --create-only` once more — it must say «no changes»; if not, drop the default and set
  `trialEndsAt = createdAt + 14 days` in `sign-up.service.ts` instead), `billingExempt Boolean @default(false) @map("billing_exempt")`, relation
  `subscriptions Subscription[]`.
- Migration: add both columns; `UPDATE businesses SET billing_exempt = true, trial_ends_at = now();` (decision 4).
- `enum Plan { STARTER PRO ADVANCED }`, `enum BillingInterval { MONTH YEAR }`,
  `enum SubscriptionStatus { ACTIVE TRIALING PAST_DUE PAUSED CANCELED }` (`@@map` snake, as `member_role`).
- `model Subscription` (`@@map("subscriptions")`): `id` uuidv7, `businessId` (FK, cascade, `@@index`),
  `paddleSubscriptionId String @unique`, `paddleCustomerId String`, `status`, `plan`, `interval`,
  `currentPeriodEndsAt DateTime?`, `cancelAt DateTime?` (Paddle's scheduled cancel), `eventAt DateTime @db.Timestamptz(6)`
  (last applied event's `occurred_at`, microseconds), `createdAt`, `updatedAt` — timestamptz(3) as the other models.
- `access.ts`:
  ```ts
  export const STAFF_LIMIT: Record<Plan, number | null> = { STARTER: 1, PRO: 5, ADVANCED: null };
  export type BillingState = 'exempt' | 'trial' | 'active' | 'pastDue' | 'expired';
  export interface Access {
    state: BillingState;
    canBook: boolean;
    staffLimit: number | null;
  }
  export function billingAccess(
    business: { billingExempt: boolean; trialEndsAt: Date },
    subscription: { status: SubscriptionStatus; plan: Plan } | null, // the live one, PAUSED/CANCELED passed as null by callers
    now: Date,
  ): Access;
  ```
  Rule as in «Planning decisions».
- Unit tests: one per state (`expired` → `staffLimit: null`); `PAST_DUE` keeps the plan limit; exempt wins over an expired trial; a
  subscription wins over a running trial (limit is the plan's, not unlimited).

**Check:** `npx prisma migrate dev` applies; `npm test -- access` green; `npm run typecheck && npm run lint`.
Commit `feat(billing): subscriptions table, trial and the access rule`.

### - [x] B2a: env and the plan catalog

**Files:** `src/config/env.ts`, `src/config/env.spec.ts`, `.env.example`, new `src/billing/plans.ts`,
`src/billing/plans.spec.ts`. Skill `back-nest`.

- Env (all optional, **all ten go together** — one `.refine` like VAPID's):
  `PADDLE_ENVIRONMENT: z.enum(['sandbox', 'production'])`, `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`,
  `PADDLE_WEBHOOK_SECRET`, `PADDLE_PRICE_STARTER_MONTH`, `…_STARTER_YEAR`, `…_PRO_MONTH`, `…_PRO_YEAR`,
  `…_ADVANCED_MONTH`, `…_ADVANCED_YEAR` (prices `z.string().regex(/^pri_[a-z\d]{26}$/)`).
  Refine: `PADDLE_ENVIRONMENT=production` only with `NODE_ENV=production`.
- `.env.example`: the block commented out, with the sandbox price IDs from
  `~/.claude/projects/-Users-mac-work-BookedUp-back/memory/paddle-sandbox-catalog.md`, and where to get the key,
  token and secret (`docs/billing.md`, B8).
- `plans.ts`: `class PlanCatalog` (provider), built from env: `isOn(): boolean`,
  `priceId(plan, interval): string`, `planOf(priceId): { plan; interval } | null`,
  `list(): { plan; interval; priceId; staffLimit }[]`.
- Unit tests: env — nine of ten set is an error; `production` with `NODE_ENV=development` is an error;
  `plans.spec` — `planOf` round-trips every `priceId`, an unknown price is `null`.

**Check:** `npm test -- env plans`, `npm run typecheck && npm run lint`.
Commit `feat(billing): Paddle env and plan catalog`.

### - [x] B2b: the payment provider and the billing module

**Files:** new `src/billing/payment-provider.ts`, `src/billing/paddle.provider.ts`, `src/billing/billing.module.ts`,
`src/app.module.ts`, `package.json`. Skill `back-nest`.

- `npm install @paddle/paddle-node-sdk`.
- `payment-provider.ts`:
  ```ts
  export interface PaymentProvider {
    createCheckout(input: { businessId: string; priceId: string }): Promise<{ transactionId: string }>;
    changePlan(subscriptionId: string, priceId: string): Promise<void>; // prorated_immediately
    portalUrl(customerId: string, subscriptionId: string): Promise<string>;
    parseWebhook(rawBody: string, signature: string): Promise<SubscriptionEvent | null>; // null: not a subscription.* event
  }
  export interface SubscriptionEvent {
    occurredAt: string; // as Paddle sent it: a Date would drop the microseconds that order events
    subscriptionId: string;
    customerId: string;
    businessId: string | null;
    status: SubscriptionStatus;
    priceId: string;
    currentPeriodEndsAt: Date | null;
    cancelAt: Date | null;
  }
  export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
  ```
- `paddle.provider.ts`: `PaddleProvider implements PaymentProvider` over the SDK (`transactions.create` with
  `customData: { businessId }` and `items: [{ priceId, quantity: 1 }]`; `subscriptions.update` with
  `prorationBillingMode: 'prorated_immediately'`; `customerPortalSessions.create`; `webhooks.unmarshal` —
  throws on a bad signature). Paddle status strings → the enum; `scheduled_change.action === 'cancel'` →
  `cancelAt`.

**Check:** `npm run typecheck && npm run lint`, the app starts with and without the env block.
Commit `feat(billing): Paddle payment provider and billing module`.

### - [x] B3: the webhook

**Files:** `src/main.ts`, `test/test-app.ts` (`{ rawBody: true }` in both `create…`), new
`src/billing/paddle-webhook.controller.ts`, `src/billing/subscription-sync.service.ts`,
`test/paddle-webhook.int-spec.ts`, `test/paddle-off.int-spec.ts`. Pattern: `src/notifications/telegram-webhook.controller.ts`. Skill
`back-nest`.

- `POST /paddle/webhook` — `@ApiExcludeController() @Public() @SkipThrottle()`, `@HttpCode(200)`,
  header `paddle-signature`, body from `req.rawBody`. Paddle off → 404 (tested in the new `test/paddle-off.int-spec.ts`; the other cases in the spec set `PADDLE_*`). Bad or missing signature (`InvalidWebhookSignatureError`, and only it)
  → 401. `parseWebhook` → `null` (not a subscription event, or one it can't read) → 200, nothing.
- `SubscriptionSyncService.apply(event: SubscriptionEvent): Promise<void>`: `businessId` null → the business of the row
  with this `paddleSubscriptionId` (`custom_data` cleared in Paddle must not lose a cancellation); no such row, or a
  `businessId` that is not a business → warn, return.
  `planOf(priceId)` null (price replaced or a dashboard test price): a row with this `paddleSubscriptionId` exists →
  update only `status`, `cancelAt`, `currentPeriodEndsAt`, `eventAt` (same order guard), `plan`/`interval` stay —
  so a cancellation is never lost; no row → warn, return. Otherwise one statement:
  insert, or update by `paddleSubscriptionId` **only where `eventAt < event.occurredAt`** (raw
  `INSERT … ON CONFLICT (paddle_subscription_id) DO UPDATE … WHERE subscriptions.event_at < excluded.event_at
AND subscriptions.business_id = excluded.business_id`; the time goes in as `${event.occurredAt}::timestamptz`,
  never through `new Date()`), `businessId` in the row from the event, never changed on
  update. An existing subscription of another business → warn, no change.
- Int tests sign bodies themselves: header `ts=<unix>;h1=<hex HMAC-SHA256(secret, "<ts>:<body>")>`, payloads
  built by a helper in the spec (shape of Paddle's `subscription.created` / `subscription.updated`):
  created → row with plan/interval/status; the same event twice → one row, unchanged `updatedAt`; an older
  `updated` after a newer → ignored; `canceled` → status CANCELED; bad signature → 401; no `businessId` → 200,
  no row; unknown price → 200, no row; `canceled` with an unknown price on an existing row → CANCELED, plan kept; `transaction.completed` → 200, nothing.

**Check:** `npm run test:int -- paddle-webhook`, `npm run typecheck && npm run lint`.
Commit `feat(billing): Paddle subscription webhook`.

### - [x] B4: `GET /businesses/:businessId/billing` and `manageBilling`

**Files:** `src/business/roles.ts`, `src/business/roles.spec.ts`, `src/business/business.policy.ts`, new
`src/billing/billing.service.ts`, `src/billing/billing.controller.ts`, `src/billing/billing.schema.ts`,
`test/billing.int-spec.ts`, `test/paddle-off.int-spec.ts`. Skills `back-access`, `back-api-contract`.

- Ability `manageBilling: (role) => role === 'OWNER'` + `BusinessPolicy.manageBilling`.
- `BillingService.accessOf(businessId: string, now: Date): Promise<Access>` — reads the business and its
  live subscription (`status in ACTIVE|TRIALING|PAST_DUE`; one without `cancelAt` first, then the latest bought —
  not `eventAt`, which every renewal moves), calls `billingAccess`; Paddle off
  → `{ state: 'exempt', canBook: true, staffLimit: null }` without a query.
- Response (`@ApiOkResponse` with the DTO, `@ApiTags('billing')`):
  `{ state, trialEndsAt, staffLimit, staffCount, subscription: { plan, interval, status, currentPeriodEndsAt, cancelAt } | null,
 plans: { plan, interval, priceId, staffLimit }[], paddle: { environment, clientToken } | null }`.
- `GET /public/paddle` → `{ environment, clientToken }`, Paddle off → 404 (for the front's `/pay`, the Paddle
  default payment link, which has no business). Its own `@Public()` controller,
  `src/billing/paddle-config.controller.ts` — not a `@Public()` method on `BillingController`, which would drop
  `@MemberOfBusiness()` (AGENTS.md). Int test: 200 in `billing.int-spec` (Paddle on); 404 in `paddle-off.int-spec`.
- Int tests: new business → `trial`, `trialEndsAt` ≈ created + 14 days; exempt row → `exempt`; trial in the past
  → `expired`; an `ACTIVE` Pro row → `active`, `staffLimit: 5`; a `CANCELED` row with expired trial → `expired`;
  a master of the business can read it; a stranger → 403. In `paddle-off.int-spec`: `GET …/billing` → `exempt`,
  `paddle: null`. `billing.int-spec` sets `PADDLE_*` in `beforeAll`.

**Check:** `npm run test:int -- billing`, `npm test -- roles`, typecheck, lint.
Commit `feat(billing): billing state endpoint and the manageBilling ability`.

### - [x] B5: checkout

**Files:** `src/billing/billing.controller.ts`, `billing.service.ts`, `billing.schema.ts`,
`test/billing.int-spec.ts` (the provider overridden with a fake recording calls). Skills `back-access`,
`back-api-contract`.

- `POST …/billing/checkout` `{ plan, interval }` → `201 { transactionId }`. `@MayInBusiness('manageBilling')`.
  Paddle off → 503. A live subscription exists → 409 (`conflictErrorSchema(['plan'])`, «Already subscribed»).
  No email is sent to Paddle: the front passes it to `Paddle.Checkout.open({ transactionId, customer: { email } })`.
- Int tests: owner gets the fake's id and the fake saw this `businessId` and Pro-month's `priceId`; admin → 403;
  with an `ACTIVE` row → 409; unknown plan → 400.

**Check:** `npm run test:int -- billing`, typecheck, lint. Commit `feat(billing): start a Paddle checkout`.

### - [x] B6: plan change and the customer portal

**Files:** the same three `src/billing/*` files, `test/billing.int-spec.ts`.

- `PUT …/billing/plan` `{ plan, interval }` → `204`; no live subscription → 409; `cancelAt` set (a scheduled
  cancel) or `PAST_DUE` → 409 «Resume the subscription or fix the payment in the portal» (Paddle refuses item changes
  then; check in the sandbox in B8); `TRIALING` → 409 «The plan can be changed once the trial ends» (Paddle takes
  only `do_not_bill` during its trial); same plan and interval →
  204: the provider asks Paddle for the current price and changes nothing if it is that one (our row is behind until
  the webhook). The row is **not** written here — the webhook brings the change.
- `POST …/billing/portal` → `201 { url }`; no subscription at all (any status) → 409.
- A failing Paddle call → 502 through `BillingService.fromPaddle` (as checkout), `@ApiBadGatewayResponse` on both;
  a declined charge on a plan change (`subscription_payment_declined`) → 409 «Fix the payment in the portal».
- Both `manageBilling`. Int tests with the fake: the provider got the subscription id and the new `priceId`;
  admin → 403; 409 cases (incl. scheduled cancel and `TRIALING`).

**Check:** `npm run test:int -- billing`, typecheck, lint. Commit `feat(billing): change plan and open the Paddle portal`.

### - [x] B7a: the cabinet booking gate

**Files:** `src/common/api-errors.ts`, `src/appointments/appointments.service.ts` (`book`),
`src/appointments/appointments.controller.ts` (402 in Swagger on `create`, `walkIn`), `appointments.module.ts`
(imports `BillingModule`), `test/billing-gates.int-spec.ts`. Skill `back-api-contract`.

- `paymentRequiredErrorSchema` — `{ statusCode: 402, error: 'Payment Required', code: 'subscriptionRequired' | 'staffLimit', message }`.
- `AppointmentsService.book`: the check goes **inside** the callback that runs under `idempotency.run`
  (`accessOf(businessId, now)`; `!canBook` → 402 `subscriptionRequired`), not before the `$transaction` — so a retry
  with the same `Idempotency-Key` of an already created booking still answers with it, not 402. `move*` and cancel
  untouched.
- Int tests (Paddle on, `PADDLE_*` in `beforeAll`): expired → cabinet create and walk-in are 402; move and cancel of
  an existing booking still work; a repeat of a successful create with the same key after the trial ended → the
  original answer.

**Check:** `npm run test:int -- billing-gates appointments`, typecheck, lint.
Commit `feat(billing): no new cabinet bookings without a subscription`.

### - [x] B7b: the public page

**Files:** `src/public-booking/public-booking.service.ts` (`business`, `book`), `public-booking.schema.ts`,
`public-booking.controller.ts` (402 on `book`), `public-booking.module.ts`, `test/billing-gates.int-spec.ts`.
Skill `back-api-contract`.

- Public business answer: `bookingOpen: boolean` (= `canBook`).
- `PublicBookingService.book`: one `accessOf` first, before looking for free masters (an expired business doesn't
  search slots, and the subscription isn't re-read per master); the gate inside `AppointmentsService.book` stays.
- Int tests: expired → public book is 402, `bookingOpen: false`; trial/active → `true`.

**Check:** `npm run test:int -- billing-gates public-booking`, typecheck, lint.
Commit `feat(billing): the public page closes without a subscription`.

### - [x] B7c: masters by plan

**Files:** `src/staff/staff.service.ts`, `staff.controller.ts`, `staff.module.ts`,
`test/billing-gates.int-spec.ts`. Skill `back-api-contract`.

- `StaffService.create` and `update` with `archived: false` on an archived row: in a transaction, lock the
  business row (`SELECT 1 FROM businesses WHERE id = … FOR UPDATE`), count active staff, `>= staffLimit` → 402
  `staffLimit`. Expired has `staffLimit: null` (no limit).
- Int tests: Starter with 1 master → second create 402, un-archive 402, rename OK; Pro downgrade case
  (3 masters on Starter) → nothing archived, adding 402; Advanced → no limit; trial → no limit.

**Check:** `npm run test:int -- billing-gates staff`, typecheck, lint.
Commit `feat(billing): masters limited by plan`.

### - [ ] B8: Paddle settings and the doc (with the user, through the `paddle-sandbox` MCP)

**Files:** new `docs/billing.md`, `AGENTS.md` (one line under «Что где»: `src/billing/` → `docs/billing.md`).
No app code. Each Paddle write below is shown to the user before it is run.

- In the sandbox also check what Paddle answers to `PUT …/billing/plan` on a subscription with a scheduled cancel
  (B6 refuses it with 409 up front), and on a `TRIALING` subscription.
- Check what Paddle does after failed charges (cancels or pauses the subscription) and whether a paused one can be
  resumed in the portal; choose cancel, and write it in `docs/billing.md` (Q5: checkout is allowed while `PAUSED`).
- Check what Paddle answers to a plan change with a declined card (expected: `subscription_payment_declined`, the
  subscription unchanged); the back answers 409 to that code only.
- Remove `trial_period` from the six sandbox prices (`prices.update`, `trial_period: null`).
- Read and report `settings.checkoutPaymentMethods`, `settings.tax`, `settings.balanceCurrency`; change nothing.
- Create a sandbox client token (`clientTokens.create`) → the user puts it in `.env` as `PADDLE_CLIENT_TOKEN`.
- Find the portal's sign-in page in the dashboard (sandbox and live differ) → `PADDLE_PORTAL_URL`; check that it asks
  for the email and shows the subscription. Check too that `custom_data.sig` reaches the subscription's webhook.
- Default payment link of the sandbox → `http://localhost:5173/pay` (`settings.checkoutUrl.update`; front F1 serves
  that page; production isn't used with the sandbox: `bookedup.live/pay` is a go-live item, set in the live account).
  `forbidden` → tell the user to grant `checkout_settings.write` or set it in Checkout > Checkout settings.
- Notification destination for `subscription.*` to a tunnel URL `https://<tunnel>/api/paddle/webhook`
  (`notificationSettings.create`); its secret → `PADDLE_WEBHOOK_SECRET`.
- `docs/billing.md`: the env block; local testing (tunnel, the webhook simulator, test card `4242 4242 4242 4242`);
  the access rule and the 402s; the double-subscription race (review focus 2; with different emails the two are two
  Paddle customers, and each signs in to the portal with its own email); a changed `PADDLE_WEBHOOK_SECRET` makes
  checkouts opened before it unsigned, so a payment in them is skipped with a warn; **go-live checklist** — live
  catalog with the same prices, live client token and notification to `https://bookedup.live/api/paddle/webhook`,
  live price IDs in the server's env (the `PADDLE_*` block of `deploy/api.env.example`: without it billing is
  silently off), no sandbox keys on `bookedup.live` (a test card would «pay» a subscription), and if production ran without Paddle for a while:
  `UPDATE businesses SET billing_exempt = true WHERE created_at < '<launch>'` to keep decision 4.

- Before live payments are turned on: the dev stand `dev.bookedup.live` with the sandbox and its own database —
  [2026-12-22-dev-stand.md](2026-12-22-dev-stand.md). Add it to the go-live checklist.

**Check:** a sandbox checkout with the test card ends with a `subscriptions` row and `GET …/billing` →
`active` (together with front F2). Commit `docs(billing): Paddle setup, local testing and go-live`.
**After B8:** ask the user whether to push and open the PR. Don't push on your own.
