# Подписка BookedUp (Paddle)

Владелец платит за Starter / Pro / Advanced через Paddle (Merchant of Record). Код — `src/billing/`.
Решения — `docs/superpowers/plans/2026-12-22-e11-subscription-back.md`.

## Env

Все одиннадцать переменных вместе или ни одной. Без них оплата выключена: записываться можно всем,
а `checkout`, смена плана и портал отвечают 503.

```
PADDLE_ENVIRONMENT=sandbox        # sandbox | production; production только при NODE_ENV=production
PADDLE_API_KEY=                   # секрет
PADDLE_CLIENT_TOKEN=              # test_… / live_…, публичный, фронт получает его из API
PADDLE_WEBHOOK_SECRET=            # секрет назначения уведомлений
PADDLE_PORTAL_URL=                # страница входа в портал покупателя (из дашборда)
PADDLE_PRICE_STARTER_MONTH=pri_…
PADDLE_PRICE_STARTER_YEAR=pri_…
PADDLE_PRICE_PRO_MONTH=pri_…
PADDLE_PRICE_PRO_YEAR=pri_…
PADDLE_PRICE_ADVANCED_MONTH=pri_…
PADDLE_PRICE_ADVANCED_YEAR=pri_…
```

ID цен песочницы — в `.env.example`. У цен не должно быть своего триала: триал даёт BookedUp.

## Правило доступа

Функция `billingAccess` (`src/billing/access.ts`), сверху вниз:

| Условие                                                       | `state`   | Новые записи | Мастеров        |
| ------------------------------------------------------------- | --------- | ------------ | --------------- |
| `billing_exempt`                                              | `exempt`  | да           | без предела     |
| подписка `ACTIVE` / `TRIALING`                                | `active`  | да           | по плану        |
| подписка `PAST_DUE` (Paddle повторяет списание)               | `pastDue` | да           | по плану        |
| идёт триал (14 дней с создания бизнеса, без карты)            | `trial`   | да           | без предела     |
| иначе (`PAUSED`, `CANCELED`, прошедшая отмена — это «ничего») | `expired` | нет          | можно добавлять |

Пределы: Starter — 1 активный мастер, Pro — 5, Advanced — без предела.

402:

- `subscriptionRequired` — новая запись (из кабинета или со страницы записи) при `expired`. Перенос, отмена,
  график, клиенты и команда работают.
- `staffLimit` — создание или разархивация мастера сверх плана. После понижения плана лишние мастера остаются.

## Как это работает

- Checkout создаёт API (`POST /businesses/:businessId/billing/checkout`, только владелец) с подписанным
  `custom_data.businessId`; фронт открывает его через Paddle.js.
- Строка `subscriptions` появляется и меняется только из webhook `POST /paddle/webhook` (снаружи —
  `/api/paddle/webhook`). Событие не новее уже применённого пропускается.
- `POST …/billing/portal` отдаёт страницу входа портала: владелец входит по email, указанному при оплате.
- `GET …/billing` отдаёт `everSubscribed`: подписка когда-то была, в том числе `PAUSED` или `CANCELED` (при них
  `subscription: null`). По нему фронт показывает ссылку на портал: там старые счета.
  Можно ли там снять паузу, не проверено (в справке Paddle для этого только API, CLI и дашборд).

### Известные ограничения

- Две вкладки могут купить две подписки: 409 отвечает только после того, как пришёл webhook первой. Лишнюю
  отменяют в портале. С разными email это два покупателя Paddle, и в портал каждый входит под своим email.
- Смена `PADDLE_WEBHOOK_SECRET` делает неподписанными checkout, открытые раньше: оплата в них пропускается с warn.
- Периодической сверки с Paddle нет: потерянное событие само не восстановится.
- При `PAUSED` checkout разрешён (409 только для `ACTIVE`, `TRIALING`, `PAST_DUE`): если Paddle поставил подписку
  на паузу после неудачных списаний, владелец может купить новую, а при возобновлении старой платить за обе.
  Поэтому в аккаунте Paddle после неудачных списаний нужна отмена, не пауза (см. чек-лист запуска).
- Paddle не меняет подписку, если до следующего списания меньше 30 минут (по его документации; в песочнице не
  воспроизводилось): API ответит 502 «попробуйте позже».

## Локальная проверка

1. Туннель до API: `cloudflared tunnel --url http://localhost:3000`.
2. В песочнице: Developer tools → Notifications, назначение `https://<туннель>/paddle/webhook` на события
   `subscription.*`; его секрет — в `PADDLE_WEBHOOK_SECRET`. Адрес быстрого туннеля меняется при каждом запуске.
3. Default payment link песочницы — `https://localhost:5173/pay` (страницу отдаёт фронт; пока фронт не слит в
   `main`, она есть только в ветке `feat/e11-billing`). `http` Paddle не принимает, а dev-сервер фронта работает
   по `http`: в ссылке из Paddle поменяйте `https` на `http` руками.
4. Тестовая карта `4242 4242 4242 4242`, любой будущий срок и CVC `100`.
5. После оплаты `GET /businesses/:businessId/billing` отвечает `state: "active"`.

События можно слать и без оплаты: Developer tools → Simulations. Подписка без подписанного `custom_data`
будет пропущена с warn — это ожидаемо.

## Проверено в песочнице (2026-12-24)

- Оплата тестовой картой: `subscription.created` и `activated` доставлены, `custom_data.sig` дошла,
  `GET …/billing` → `active`.
- Смена Pro → Advanced через `PUT …/billing/plan`: 204, новый план пришёл webhook'ом.
- Запланированная отмена: Paddle **принимает** смену цены при `prorated_immediately` (отмена остаётся
  запланированной). API всё равно отвечает 409: сначала возобновить подписку в портале.
- Отмена сразу: статус `canceled`, бизнес с идущим триалом вернулся в `trial`.

Не проверено: отклонённая карта при смене плана (`subscription_payment_declined`), исход неудачных списаний,
вход в портал по email (`POST …/billing/portal`) и смена плана у подписки в триале (код отвечает 409 «после
триала»). Для отклонённых списаний у Paddle есть тестовая карта `4000 0027 6000 3184` (первая оплата проходит,
следующие отклоняются; по его документации, в песочнице не пробовали).

## Запуск боевых платежей

- [ ] Стенд `dev.bookedup.live` с песочницей и своей базой (`docs/superpowers/plans/2026-12-22-dev-stand.md`).
- [ ] Paddle одобрил сайт (Website approval).
- [ ] Боевой каталог с теми же ценами и региональными переопределениями, без триалов.
- [ ] Боевые client token и API key; уведомления на `https://bookedup.live/api/paddle/webhook`.
- [ ] Default payment link боевого аккаунта — `https://bookedup.live/pay`.
- [ ] Paddle → Retain → Payment Recovery → Subscription Status: после неудачных списаний — отмена, не пауза
      (иначе возможна двойная оплата, см. «Известные ограничения»).
- [ ] Все одиннадцать `PADDLE_*` в `/opt/bookedup/api.env` (см. `deploy/api.env.example`): без них оплата молча
      выключена. Ключей песочницы на `bookedup.live` быть не должно: тестовая карта «оплатила» бы подписку.
- [ ] Прямо перед первым запуском с ключами, один раз:
      `UPDATE businesses SET billing_exempt = true WHERE created_at < now();` — бизнесы, созданные до запуска,
      бесплатны навсегда. Позже этот запрос сделал бы бесплатными и платящих.
