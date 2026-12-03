# Test data for the manual test plan

`npm run qa` fills the **local** database with what the manual test plan (BookedUp-front,
`docs/manual-test-plan.html`) needs, and stands in for the Telegram bot when a client confirms a phone. It
refuses a database that isn't on localhost.

## Once: a fake Telegram bot

The booking page lets a client book only when Telegram is on (`clientSignIn`). Without a real bot, add to `.env`:

```dotenv
TELEGRAM_BOT_TOKEN=0:qa-fake
TELEGRAM_BOT_USERNAME=bookedup_qa_bot
# Set, so the dev back doesn't poll Telegram with the fake token.
TELEGRAM_WEBHOOK_SECRET=qa-fake
```

and restart `npm run start:dev`. «Open Telegram» then leads to a bot that doesn't exist, and messages to
Telegram fail in the log (`401`) — expected. With a real test bot, put its settings instead and skip
`qa -- confirm`.

## Commands (the back running on `PORT` from `.env`)

| Command                          | What it does                                                                                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run qa -- seed`             | Deletes what it made before, then makes it again through the API: three businesses with masters and schedules, two bookings of a client, a full group. Prints the manage links. |
| `npm run qa -- confirm [+7999…]` | Confirms the newest waiting client login with this phone (default `+79990000001`, the client with the bookings) — what the bot does when the client shares a contact.           |
| `npm run qa -- clean`            | Deletes what `seed` made.                                                                                                                                                       |

Sign-up allows 10 accounts an hour from one address and `seed` makes three: after a few runs restart the back
(the limits are in memory).

## What `seed` makes

Password of every owner: `qa-pass-1234`.

| Owner                   | Business, page                                       | Masters                                                                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `owner.qa@example.com`  | Студия Йога Плюс Центр, `/book/yoga-plus-qa`, Moscow | Маша Мастер — weekdays 09–21 by 30 min, Saturday 10–13; Катя — weekdays 12–18 by 60 min; Пётр — groups «Йога» (1 seat, daily 08:00, tomorrow's is full) and «Футбол дети» (12 seats, daily 17:00); Анна — no hours |
| `owner2.qa@example.com` | Фитнес Б, `/book/fitness-b-qa`, Moscow               | Only groups: Лена — none; Олег Тренер — «Пилатес» (6 seats, Mon–Sat 19:00)                                                                                                                                         |
| `owner4.qa@example.com` | Кабинет Ники, `/book/solo-qa`, `Pacific/Kiritimati`  | One master, Ника — Mon–Sat 10–18 by 60 min                                                                                                                                                                         |

Client Ира `+79990000001` has two bookings with Маша Мастер (tomorrow and in about two weeks); Анна
`+79990000002` holds tomorrow's «Йога». A phone has at most 15 bookings to come, none more than 31 days ahead: for new bookings sign in with
another phone (`npm run qa -- confirm +79990000003`).

`seed` uses the emails, slugs and phones above and deletes them first: the manual plan's sign-up scenarios
(1, 7) need `npm run qa -- clean` before them.
