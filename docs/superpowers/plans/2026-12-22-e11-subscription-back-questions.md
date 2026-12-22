# E11 back — открытые вопросы

## Q1 — occurredAt: строка вместо Date

2026-12-22. Задача B2b, `src/billing/payment-provider.ts`.

В плане `SubscriptionEvent.occurredAt: Date`, но `Date` хранит только миллисекунды, а колонка `event_at` —
`timestamptz(6)`, чтобы порядок событий определялся по микросекундам Paddle. Два события в одну миллисекунду
выглядели бы одновременными, и второе отбросилось бы.

**Принятое допущение:** `occurredAt: string` — время Paddle как пришло (ISO 8601); B3 передаёт его в SQL как
`::timestamptz`.

Статус: open
