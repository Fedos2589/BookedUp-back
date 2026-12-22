# E11 back — открытые вопросы

## Q1 — occurredAt: строка вместо Date

2026-12-22. Задача B2b, `src/billing/payment-provider.ts`.

В плане `SubscriptionEvent.occurredAt: Date`, но `Date` хранит только миллисекунды, а колонка `event_at` —
`timestamptz(6)`, чтобы порядок событий определялся по микросекундам Paddle. Два события в одну миллисекунду
выглядели бы одновременными, и второе отбросилось бы.

**Принятое допущение:** `occurredAt: string` — время Paddle как пришло (ISO 8601); B3 передаёт его в SQL как
`::timestamptz`.

Ревью подтвердило; план (B2b, B3) обновлён.

Статус: closed

## Q2 — песочница Paddle при `NODE_ENV=production`

2026-12-22. Ревью B1–B2b, `src/config/env.ts`.

Запрещён боевой Paddle вне `production`, обратное разрешено: с ключами песочницы на bookedup.live подписку можно
«оплатить» тестовой картой. Нужен ли стенд с `NODE_ENV=production` и песочницей?

**Принятое допущение:** нужен может быть, поэтому проверку env не ужесточаю; запрет песочницы на bookedup.live внесён в
go-live чек-лист B8.

Статус: open

## Q3 — свой таймаут к Paddle вместо `@nestjs/resilience`

2026-12-22. Ревью B1–B2b, `src/billing/paddle.provider.ts`.

SDK Paddle не даёт ни `signal`, ни настройки таймаута. `@nestjs/resilience` потребовал бы новую зависимость и модуль с
глобальным interceptor ради одного предела, а отменить запрос он здесь тоже не может.

**Принятое допущение:** маленький `Promise.race` на 10 с в провайдере. Появится второй такой случай — стоит перейти на
`@nestjs/resilience`.

Статус: open

## Q4 — checkout у бесплатного навсегда бизнеса (`billing_exempt`)

2026-12-22. Задача B5, `src/billing/billing.service.ts`.

План не говорит, можно ли начать checkout бизнесу с `billing_exempt = true`: платить ему не за что, а подписка ничего не
изменит (exempt сильнее неё).

**Принятое допущение:** не запрещаю — фронт по `state: 'exempt'` не показывает покупку. Запретить — это 409 в
`BillingService.checkout`.

Статус: open
