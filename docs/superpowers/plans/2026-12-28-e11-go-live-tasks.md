# План: боевые тарифы и запуск оплаты

> **Исполнителю (Sonnet):** одна задача = одна свежая сессия (`/clear` между ними), без субагентов. Читайте свою
> задачу, «Общие правила», AGENTS.md своего репозитория и названные файлы. Задача оказалась больше описанной —
> остановитесь и скажите. Проверка прошла — отметьте чекбокс и закоммитьте. Push, PR, merge, деплой и любая запись в
> Paddle или на сервер — только после «да» пользователя на показанную команду.

**Цель:** владелец бизнеса на `bookedup.live` платит за подписку настоящей картой по новым тарифам в цене своей страны.

**Спецификация:** [эпик](2026-12-28-e11-go-live.md), цены — [`docs/pricing.md`](../../pricing.md).

**Подход:** сначала стенд с песочницей, затем тарифы (бэк и фронт одним релизом, оплата на проде ещё выключена), затем
боевой каталог и последними — боевые ключи.

## Общие правила

- Лимиты активных мастеров: Starter 2, Pro 8, Advanced `null`. База USD (мес / год): 12.99 / 129.99, 39.99 / 399.99,
  89.99 / 899.99. Местные суммы — только из `docs/pricing.md`, по курсу не пересчитывать.
- У всех шести цен `tax_mode: internal`, `trial_period: null`. Цены песочницы обновлять, ID не меняются.
- Боевые ключи — только на `bookedup.live`, песочница — только на dev и локально. Все одиннадцать `PADDLE_*` или ни одной.
- Секреты не попадают в чат, коммиты и вывод команд: в `api.env` их вписывает пользователь.
- Лимиты в бэке, на лендинге и в условиях меняются **одним релизом**: ветки `epic/tariffs` обоих репозиториев мержатся
  подряд и сразу выкладываются обе (T15). Релиз только одной стороны между этими merge запрещён.
- Интеграционные тесты бэка запускать без локального `.env` (иначе тесты уведомлений падают из-за ключей в нём).

## На что смотреть при ревью

1. Длинная цена (`₫16,329,999`) на телефоне 390 px не даёт горизонтальной прокрутки — T11.
2. Paddle вернул не все шесть цен: базовые USD у всех планов, а не смесь валют — T11.
3. Paddle.js заблокирован или завис: цены на лендинге видны всё равно — T11.
4. У Starter с двумя мастерами возврат третьего из архива даёт 402 — T7.
5. `deploy.sh --dev` при любой ошибке в настройках не трогает проект `bookedup` — T3.

## Порядок

| Задача                                    | Кто                  | Репозиторий     | Ветка                                   | Зависит от           |
| ----------------------------------------- | -------------------- | --------------- | --------------------------------------- | -------------------- |
| U1 DNS, бот, доступ к Paddle              | пользователь         | —               | —                                       | —                    |
| T0 релиз текущего `main`                  | агент + «да»         | оба             | `main`                                  | —                    |
| T1 Release с веток, прод только из `main` | агент                | back, front     | `epic/dev-stand`, `ci/release-branches` | —                    |
| T2 compose и Caddy стенда                 | агент                | back            | `epic/dev-stand`                        | —                    |
| T3 `deploy.sh --dev`                      | агент                | back            | `epic/dev-stand`                        | T1, T2               |
| T4 прод-Caddy отдаёт dev-домен            | агент                | back            | `epic/dev-stand`                        | T3                   |
| U2 ключи песочницы, env стенда            | пользователь         | —               | —                                       | T4                   |
| T5 подъём стенда                          | агент + пользователь | сервер          | `main`                                  | T0, T4, U1, U2       |
| T6 документы стенда                       | агент                | back            | `docs/dev-stand`                        | T5                   |
| T7 лимиты 2 / 8                           | агент                | back            | `epic/tariffs`                          | —                    |
| T8 скрипт цен для Paddle                  | агент                | back            | `epic/tariffs`                          | —                    |
| T9 цены в песочнице                       | агент + «да»         | Paddle sandbox  | —                                       | T8                   |
| T10 общий код цен                         | агент                | front           | `epic/tariffs`                          | —                    |
| T11 цены Paddle на лендинге               | агент                | front           | `epic/tariffs`                          | T10                  |
| T12 условия и правило о локалях           | агент                | front           | `epic/tariffs`                          | —                    |
| T13 проверка тарифов на dev               | агент + пользователь | сервер          | обе `epic/tariffs`                      | T5, T7, T9, T11, T12 |
| T14 неудачные списания и портал на dev    | агент + пользователь | back (документ) | `epic/tariffs`                          | T13                  |
| T15 релиз тарифов на прод                 | агент + «да»         | оба             | `main`                                  | T13, T14             |
| U3 настройки боевого Paddle               | пользователь         | —               | —                                       | U1                   |
| T16 боевой каталог                        | агент + «да»         | Paddle live     | —                                       | T9, T15, U3          |
| U4 боевые ключи                           | пользователь         | —               | —                                       | T16                  |
| T17 включение                             | агент + пользователь | сервер          | —                                       | T14, T15, U4         |
| U5 настоящая покупка                      | пользователь         | —               | —                                       | T17                  |
| T18 возврат и закрытие эпика              | агент + пользователь | back            | `docs/go-live-done`                     | U5                   |

T1–T6 и T7–T12 можно вести параллельно. Ветки — от свежего `main`. Перед merge веток `epic/dev-stand` и `epic/tariffs` —
ревью на Opus в отдельной сессии по диффу ветки. `/run-epic` годится только для T2–T4 и T7–T8 (back), T10–T12 (front):
остальное — сервер, Paddle и решения пользователя.

---

## Этап 0. Заранее

### - [ ] U1. Пользователь: долгое и внешнее

- [x] DNS: запись `dev` → тот же сервер, что `bookedup.live`. Готово: `dig +short dev.bookedup.live` отвечает его адресом.
      Нужно **до** выкладки T4: иначе Caddy прода впустую запрашивает сертификат, а число таких отказов ограничено.
- [x] Второй Telegram-бот в BotFather; токен и имя — в менеджер паролей.
- [ ] Боевой аккаунт Paddle: проверка бизнеса и личности пройдена полностью, способ выплат задан. Одобрение сайта — не
      всё; если что-то ещё на проверке, она идёт днями.
- [ ] Вход MCP `paddle-live` в Claude Code (OAuth). До T16 в нём только чтение.

### - [x] T0. Релиз текущего `main` на прод

На проде (2026-12-28) — API `9348d5d`, фронт `b2a40f7`; в `main` уже подтверждение email с миграцией
`20261225105743_email_verified_at`. Выложить отдельно, чтобы откат тарифов не задел эту работу.

- [x] По скиллу `deploy`: обе стороны.

**Проверка:** `deploy/smoke.sh bookedup.live` — все строки `ok`; `GET /api/public/paddle` — 404.

---

## Этап 1. Стенд `dev.bookedup.live`

Основа — [план стенда](2026-12-22-dev-stand.md): его «Shape» и «Traps» в силе, пять решений «Proposed in planning»
подтверждены 2026-12-28. Ниже — нарезка его S1–S5 и то, что он не решал.

### - [x] T1. Release с веток, прод только из `main` (S1)

**Файлы:** back — `.github/workflows/release.yml`, `deploy/deploy.sh`, `.claude/skills/deploy/SKILL.md`; front —
`.github/workflows/release.yml`.

- [x] back: убрать шаг «Only main is released»; front: убрать `if: github.ref == 'refs/heads/main'` у job. Шаг «CI
      passed on this commit» остаётся в обоих.
- [x] `deploy.sh`: до rsync для каждого sha, кроме `-`, спросить
      `https://api.github.com/repos/Fedos2589/<BookedUp-back|BookedUp-front>/compare/main...<sha>`. Пропускать `status`
      `identical` и `behind`; другой ответ или ошибка сети — отказ. Проверка идёт и при `DRY_RUN=1`.
- [x] Скилл: Release умеет ветки, но на прод идёт только голова `main`.

**Проверка:** `shellcheck deploy/*.sh`; `DRY_RUN=1 deploy/deploy.sh bookedup <sha>` с sha из `main` печатает скрипт, с sha
ветки отказывает до ssh. После push и открытия PR (с «да»): Release на ветке собирает образ в обоих репозиториях.

### - [x] T2. Compose и Caddy стенда (S2, первая половина)

**Файлы:** новые `deploy/compose.dev.yml`, `deploy/Caddyfile.dev`; `deploy/api.env.example`, `deploy/.env.example`.

- [x] `compose.dev.yml` накладывается на `compose.yml`:
  - `web`: `ports: !reset []`, `Caddyfile.dev` вместо `Caddyfile`, сети `default` и внешняя `edge` с псевдонимом
    `bookedup-dev-web`;
  - `api`: `TRUST_PROXY: 2`, порт `127.0.0.1:3002:3001` вместо 3001 (`!override`), в `edge` не входит;
  - предел памяти у всех четырёх сервисов.
- [x] `Caddyfile.dev`: сайт на `:80`, без сертификатов, те же маршруты, что в `Caddyfile`, заголовок
      `X-Robots-Tag: noindex` на всех ответах, `trusted_proxies` для частных сетей.
- [x] `.env.example`: строки стенда `COMPOSE_PROJECT_NAME=bookedup-dev` и `COMPOSE_FILE=compose.yml:compose.dev.yml`
      (без них ручной `docker compose` в папке стенда возьмёт `name: bookedup` — проект прода).
- [x] `api.env.example`: для стенда блок `PADDLE_*` с `sandbox`, свой бот; `RESEND_API_KEY` и `MAIL_FROM` не задаются.

**Проверка:** `docker compose config` для прода совпадает с `main`; стенд, запущенный локально (`docker network create
edge`), отвечает 200 на `/api/health` изнутри `edge`, в ответе есть `X-Robots-Tag`; имена контейнеров и томов
начинаются с `bookedup-dev`.

### - [x] T3. `deploy.sh` для двух стендов (S2, вторая половина)

**Файлы:** `deploy/deploy.sh`.

**Интерфейс:** `deploy.sh [--dev] <ssh-target> [api-sha|-] [web-sha|-]`; без `--dev` — прод, как сейчас.

- [x] `--dev`: папка `/opt/bookedup-dev`; скрипт **сам** экспортирует `COMPOSE_PROJECT_NAME=bookedup-dev` и
      `COMPOSE_FILE=compose.yml:compose.dev.yml` после чтения `.env`; без `backup.sh`; без проверки «sha в `main`».
      В rsync добавить `compose.dev.yml` и `Caddyfile.dev`.
- [x] До скачивания образов отказать, если `DOMAIN` в `.env` не подходит стенду (`dev.` только у dev) или в `api.env`
      чужой `PADDLE_ENVIRONMENT`: dev принимает `sandbox` или отсутствие, прод — `production` или отсутствие.
      Значения переменных не печатать.
- [x] Перед `up`: `docker network inspect edge` или `docker network create edge` — на обоих стендах.
- [x] Подсказка об откате в `failed()` называет тот же стенд (`--dev`).

**Проверка:** `shellcheck deploy/*.sh`; `DRY_RUN=1` без `--dev` отличается от `main` только новыми проверками и сетью; с
`--dev` в выводе нет `/opt/bookedup/` и `backup.sh`; удалённая часть, запущенная локально с `sandbox` в `api.env` прода и с
`production` на dev, отказывает в обоих случаях до `docker compose`.

### - [x] T4. Прод-Caddy отдаёт dev-домен (S3)

**Файлы:** `deploy/compose.yml`, `deploy/Caddyfile`, `deploy/server-setup.sh`, `deploy/deploy.sh`.

- [x] `compose.yml`: у `web` сети `default` и `edge` (`external: true`, `name: edge`); остальные сервисы только в `default`.
- [x] `Caddyfile`: сайт `dev.{$DOMAIN}` → `reverse_proxy bookedup-dev-web:80`.
- [x] `server-setup.sh`: сеть `edge` и папка `/opt/bookedup-dev` (владелец `deploy`).
- [x] `deploy.sh`: после `up` сравнить Caddyfile внутри контейнера `web` с файлом на диске; отличаются —
      `docker compose up -d --force-recreate web`. Файл примонтирован, rsync его подменяет, и сам Caddy остаётся на старом.

**Проверка** (оба проекта локально): каждый домен отдаёт свой фронт и API; dev остановлен — прод отвечает, dev даёт 502;
в логе dev-API виден IP клиента, а не Caddy; `shellcheck`. Затем ревью ветки, PR и merge с «да» (вместе с веткой фронта из T1).

### - [x] U2. Пользователь: ключи песочницы

- [x] API key и client token песочницы, адрес портала (`PADDLE_PORTAL_URL`) из кабинета.
- [x] `ssh bookedup`: `sudo install -d -o deploy -g deploy /opt/bookedup-dev` (`/opt` принадлежит root, пароль sudo — в
      менеджере паролей).
- [x] На сервере `/opt/bookedup-dev/.env` и `api.env` по примерам, режим 600, свои секреты; копия в менеджере паролей.
      Секрет уведомлений появится в T5, до него блок `PADDLE_*` закомментирован целиком.

### - [x] T5. Подъём стенда (S4, с пользователем)

Каждую команду показать до запуска.

- [x] `server-setup.sh` на сервере не запускать: он обновляет пакеты и может перезапустить контейнеры. Папка стенда
      есть с U2, сеть `edge` создаёт `deploy.sh`.
- [x] Release и деплой прода из `main` (новый Caddy, несколько секунд простоя), `deploy/smoke.sh bookedup.live`.
- [x] `deploy/deploy.sh --dev bookedup <api-sha> <web-sha>` теми же sha; webhook dev-бота.
- [x] Песочница: **новое** назначение уведомлений `https://dev.bookedup.live/api/paddle/webhook` на `subscription.*`
      (локальное «BookedUp local» остаётся; чужие события стенд пропускает по подписи). Секрет пользователь
      вписывает в `api.env`, раскомментирует блок, деплой повторить с `-` `-`.
- [x] Default payment link песочницы: `https://localhost:5173/pay` → `https://dev.bookedup.live/pay`.

**Проверка:** `smoke.sh` — всё `ok` для обоих доменов; на dev `GET /api/public/paddle` — 200 и `sandbox`, на проде — 404;
оплата картой `4242 4242 4242 4242` на dev даёт `state: active`; этого бизнеса нет в базе прода.
**Откат:** прод — `deploy.sh` с прошлой парой sha из `releases.log`, запущенный из worktree на коммите `main` до merge
`epic/dev-stand` (sha меняет только образы, а `Caddyfile` и `compose.yml` едут из папки запуска), затем в
`/opt/bookedup` — `docker compose up -d --force-recreate web`. Dev можно остановить, прод от него не зависит.

### - [ ] T6. Документы стенда (S5)

**Файлы:** `docs/deploy.md`, `.claude/skills/deploy/SKILL.md`, `docs/billing.md`.

- [ ] Деплой на dev, его логи, сброс базы (нужен, когда брошена ветка с миграцией). «Релиз» значит прод, dev — только
      когда назван. `docs/billing.md` про payment link стенда и локальный `?_ptxn=` уже обновлён (PR #113).

**Проверка:** сброс базы dev и повторный деплой строго по документу; `releases.log` прода не изменился.

---

## Этап 2. Тарифы

### - [x] T7. Лимиты 2 / 8 / без предела

**Файлы:** `src/billing/access.ts`, `src/billing/access.spec.ts`, `src/billing/plans.spec.ts`, `test/billing.int-spec.ts`,
`test/billing-gates.int-spec.ts`, `docs/billing.md`.

- [x] Сначала тесты. `access.spec`: `STAFF_LIMIT` равен `{ STARTER: 2, PRO: 8, ADVANCED: null }`, у `PAST_DUE` Starter
      `staffLimit: 2`. `plans.spec` и `billing.int-spec`: у Pro 8 вместо 5.
- [x] `billing-gates.int-spec`, «masters on a plan»: в тестах «takes no more…», «refuses to bring an archived…» и «lets only
      one of two simultaneous…» начинать с `onPlan('STARTER', 1)`, в конце `active()` равно 2. «keeps everyone after a
      downgrade» (3 мастера) не меняется. В «has no limit on Advanced» — `onPlan('ADVANCED', 8)`, чтобы тест переходил
      предел Pro.
- [x] Увидеть падение, затем поменять `STAFF_LIMIT`.
- [x] `docs/billing.md`: пределы 2 / 8; цены имеют `tax_mode: internal`, налог внутри цены везде, включая США; в «Новая
      страна» назвать `npm run paddle:prices` (T8).

**Проверка:** `npm test`, `npm run test:int` зелёные; `git grep -nE "STARTER: 1|PRO: 5|Pro — 5" -- src test docs/billing.md` пуст.

### - [x] T8. Скрипт цен: `docs/pricing.md` → тело запросов Paddle

Таблица нужна трижды (песочница, бой, новые страны); 210 сумм руками не переносить.

**Файлы:** новые `src/billing/paddle-prices.ts`, `src/billing/paddle-prices.spec.ts`, `scripts/paddle-prices.ts`;
`package.json` (`paddle:prices`, по образцу `whatsapp:templates`).

**Интерфейс:** `paddlePrices(markdown: string): Record<'STARTER_MONTH' | 'STARTER_YEAR' | 'PRO_MONTH' | 'PRO_YEAR' | 'ADVANCED_MONTH' | 'ADVANCED_YEAR', PaddlePrice>`, где
`PaddlePrice = { unit_price: Money; unit_price_overrides: { country_codes: string[]; unit_price: Money }[]; tax_mode: 'internal'; trial_period: null }`,
`Money = { amount: string; currency_code: string }`. Сумма — в наименьших единицах: ×100 у всех валют, кроме `CLP`, `JPY`,
`KRW`, `VND`. Строка «US и все страны без своей строки» — это `unit_price`, а не переопределение.

- [x] Тесты на настоящем `docs/pricing.md`: у каждой цены 34 переопределения и 109 стран, ни одна не повторяется;
      `STARTER_MONTH`: база `1299` USD, `JP` `2199`, `HU` `359900`, `GE` `999` USD; `ADVANCED_YEAR`: `VN` `16329999`,
      `CO` `214999900`; `PRO_YEAR`: `PL` `149900`.
- [x] Тесты отказа: повтор страны и нечитаемая сумма бросают ошибку с названием строки.
- [x] Скрипт печатает результат одной строкой JSON.

**Проверка:** `npm test`; `npm run --silent paddle:prices | wc -c` меньше 30 000 (предел кода MCP — 32 000 знаков).

### - [x] T9. Цены в песочнице (бывшая R2)

**Инструмент:** MCP `paddle-sandbox`; ID цен — в `.env.example`. Одну цену обновить первой, проверить, затем остальные.

- [x] Показать пользователю шесть изменений (база, число переопределений, `tax_mode`), после «да» —
      `client.prices.update` с телом из `npm run --silent paddle:prices`.
- [x] `client.settings.currencyConversions.get()`: все валюты `enabled: false` (так было 2026-12-28). Поэтому страны без
      строки, например `GL`, `PF`, `FK`, платят ровно базу в USD.
- [x] Прочитать цены и сравнить с JSON скрипта целиком.

**Проверка:** `client.pricingPreview.preview` по шести ценам и первой стране каждой строки таблицы, а ещё `US`
(`postal_code: 10001`), `GL`, `ID`: `totals.total` и валюта равны таблице. Не больше 50 вызовов за один запуск.

### - [x] T10. Общий код цен во фронте

Лендингу нельзя грузить `src/pages/billing/` (`check:chunks`), поэтому общее уходит в `src/billing/`. Поведение то же.

**Файлы:** новый `src/billing/pricePreview.ts`; `src/pages/billing/yearlySaving.ts` и его тест → `src/billing/`;
`src/pages/billing/usePricePreview.ts`, `monthlyPrice.ts`, `PlanTiers.tsx`.

**Интерфейс:** `src/billing/pricePreview.ts` отдаёт `PriceQuote` и
`pricePreviewOptions(paddle: PaddleConfig | undefined, priceIds: string[])` — `queryOptions` с прежними ключом, `retry: false`
и `staleTime`, данные `Record<string, PriceQuote>`. `usePricePreview(billing)` остаётся и добавляет только своё `enabled`.

**Проверка:** тесты `src/pages/billing/` проходят без правок, кроме путей импорта; `npm test`, `npm run typecheck`,
`npm run lint`, `npm run build && npm run check:chunks`.

### - [x] T11. Цены Paddle на лендинге

**Файлы:** новые `src/pages/landing/basePlans.ts`, `src/pages/landing/useLandingPlans.ts`;
`src/pages/landing/PricingSection.tsx`, `PricingSection.module.scss`, `landing.test.tsx`, `e2e/smoke.spec.ts`;
`src/locales/en.json`, `src/locales/ru.json`; `docs/plans/2026-12-17-landing-front.md` (отметить A3: бэк уже отдаёт `plans`).

**Интерфейс:** `useLandingPlans(): Record<Plan, { staffLimit: number | null; MONTH: PriceQuote; YEAR: PriceQuote }>`.
Сразу отдаёт `BASE_PLANS` (2 / 8 / `null`, суммы из «Общих правил»). `GET /api/public/paddle` ответил 200 — лимиты из
ответа; `PricePreview` вернул **все шесть** цен — цены из него. Запрос конфига — `retry: false`.

- [x] Тесты в `landing.test.tsx` (Paddle подменять, как в `checkout.test.tsx`):
  - 404: `$129.99`, `$399.99`, `$899.99`; по «Monthly» — `$12.99`, `$39.99`, `$89.99`; «Up to 2 masters», «Up to 8 masters»;
  - 200 и шесть цен: тексты Paddle, долларовых нет; лимиты из ответа API (дать 3 и 9, чтобы отличить от констант);
  - `initializePaddle` отклонён, и `PricePreview` не отвечает никогда: базовые цены;
  - пришло пять цен из шести: базовые у всех планов;
  - скидка: 4900/49900, 14900/149900, 29900/299900 PLN — `−15%`, `−16%`, `−16%` на карточках; у базовых цен одна `−17%` у
    переключателя (правило `PlanTiers`). Константу `YEARLY_SAVING` удалить.
- [x] Локали: `billing.tiers.STARTER` (карточка на лендинге и в `/billing`) — «For one or two specialists» /
      «Для одного-двух специалистов».
- [x] e2e: подмена Paddle.js по образцу `e2e/billing.spec.ts` с ценами `₫16,329,999`; на 390 px `scrollWidth` равен 390. В
      прежних тестах лендинга заглушить `**/api/public/paddle` ответом 404.

**Проверка:** `npm test`, `npm run test:e2e`, `npm run build && npm run check:chunks`; глазами `/` и `/ru` на 390 и 1440 px;
`git grep -nE "For one specialist|Для одного специалиста" -- src e2e` пуст.

### - [x] T12. Условия и правило о локалях (вместе с R4)

**Файлы:** `src/pages/legal/content/en/terms.md`, `src/legal/documents.ts`, `src/pages/signUp/signUp.test.tsx`,
`src/pages/invite/invite.test.tsx`, `src/pages/legal/content/en/privacy.md`,
`src/pages/legal/content/en/subprocessors.md`, `AGENTS.md`.

Условия есть только на английском, других языков нет. Уведомлять владельцев не нужно. Условия: лимиты растут, а
бизнесы до запуска бесплатны. Политика конфиденциальности: изменение не считаем важным — Paddle уже назван в ней и в
субподрядчиках, добавляется только IP-адрес для показа цены.

- [x] `terms.md`: «1, 5 or unlimited» → «up to 2, up to 8 or unlimited».
- [x] `privacy.md` и `subprocessors.md`: Paddle получает IP-адрес посетителей страницы с ценами, в том числе без
      аккаунта, чтобы показать цену в местной валюте (после T11 лендинг вызывает `PricePreview`).
- [x] `TERMS_VERSION` и даты `privacy`, `subprocessors` — предполагаемый день T15; даты остальных документов не менять.
      В двух тестах вместо строки `'2026-12-22'` импортировать `TERMS_VERSION`.
- [x] `AGENTS.md`, рядом с правилом о текстах и локалях: новая локализация или страна — по разделу «Новая страна или
      локализация» в `docs/billing.md` репозитория BookedUp-back.

**Проверка:** `npm test`, `npm run test:e2e`; `git grep -n "1, 5 or" -- src` пуст; `/legal/terms`, `/legal/privacy` и
`/legal/subprocessors` показывают новую дату.

### - [x] T13. Проверка тарифов на dev (вместе с R3)

- [x] Влить свежий `main` (с T1–T4) в обе `epic/tariffs`: без него Release с ветки и `deploy.sh --dev` не работают.
- [x] Ревью обеих `epic/tariffs` на Opus, правки. Push и PR с «да» (CI идёт только на PR), Release с обеих веток,
      `deploy/deploy.sh --dev bookedup <api-sha> <web-sha>`.
- [x] Лендинг без входа: цена — строка таблицы для страны, откуда открыт браузер. С блокировщиком `cdn.paddle.com` — базовые USD.
- [x] Какие куки и записи в хранилище появляются на `/` от Paddle.js. Есть новые — описать в разделе Cookies
      `privacy.md`.
- [x] `/billing` и checkout: в окне Paddle сменить страну на DE, IN, VN, US — итог равен таблице, налог внутри.
      Вёрстка карточек на телефоне цела.
- [x] Starter с двумя мастерами: третий — отказ с понятным текстом. Лимиты в `/billing`, на лендинге, в условиях и в
      `GET /api/public/paddle` одинаковы.

**Проверка:** всё выше сошлось; расхождение чинится в ветке до T15.

Сделано 2026-12-29 (api `46c670d`, web `59d03fc`). Лендинг из TH — строка TH, с блокировщиком — USD; checkout Starter за
год в DE, IN, VN, US равен таблице. Новая кука `__cf_bm` на `paddle.com` описана в `privacy.md` (`59d03fc`). Отказ на
третьего мастера — только на оплаченном Starter: на триале предела нет. Помесячные цены в checkout не смотрели.

### - [ ] T14. Неудачные списания и портал на dev

Закрывает «Не проверено» из `docs/billing.md`: на боевых деньгах это выяснять поздно. **Файлы:** `docs/billing.md`.

- [ ] Пользователь: песочница → Retain → Payment Recovery → Subscription Status — отмена, не пауза.
- [ ] Подписка на Starter картой `4000 0027 6000 3184`, затем переход на Pro (при понижении доплаты нет и отклонять
      нечего): подписка не изменилась, API отвечает 409.
- [ ] Перенести следующее списание ближе (`subscriptions.update`, `next_billed_at`, запись — с «да»): приходит `PAST_DUE`,
      кабинет показывает предупреждение, запись открыта.
- [ ] «Портал» в кабинете: вход по email покупателя, видны подписка и счета, отмена доходит до кабинета.
- [ ] Записать увиденное в `docs/billing.md`, включая то, что проверить не удалось.

**Проверка:** в разделе «Не проверено» остались только пункты с причиной. Коммит — в `epic/tariffs` до её merge.

### - [ ] T15. Релиз тарифов на прод

- [ ] `TERMS_VERSION` и даты `privacy`, `subprocessors` равны сегодняшней; нет — поправить в ветке и дождаться CI.
- [ ] С «да»: merge `epic/tariffs` в `main` бэка и фронта подряд, Release обоих, один
      `deploy/deploy.sh bookedup <api-sha> <web-sha>` с **обоими** sha.

**Проверка:** `smoke.sh` — всё `ok`; `/` и `/ru` показывают $12.99 / $39.99 / $89.99 и 2 / 8 / без предела, `/legal/terms` —
новый текст; `GET /api/public/paddle` — всё ещё 404. **Откат:** прошлая пара sha, тоже обе стороны.

---

## Этап 3. Боевые платежи

### - [ ] U3. Пользователь: настройки боевого кабинета

- [ ] Default payment link `https://bookedup.live/pay`; домен в Website approval одобрен.
- [ ] Retain → Payment Recovery → Subscription Status: отмена, не пауза.
- [ ] Портал покупателя включён; его адрес понадобится для `PADDLE_PORTAL_URL`.

### - [ ] T16. Боевой каталог

**Инструмент:** MCP `paddle-live`. Каждую запись показать пользователю и ждать «да». Сначала чтение: каталог пуст.

- [ ] Три продукта (Starter, Pro, Advanced; `tax_category: saas`) и шесть цен: тела из `npm run --silent paddle:prices`, `name`,
      `description`, `billing_cycle` и `quantity` — как в песочнице.
- [ ] `currencyConversions`: все `enabled: false`; иначе — показать и выключить с «да».
- [ ] Назначение уведомлений `https://bookedup.live/api/paddle/webhook`, те же события `subscription.*`. Секрет в ответе не
      печатать: пользователь берёт его в кабинете.
- [ ] Отдать пользователю шесть строк `PADDLE_PRICE_*` с боевыми ID (не секрет).

**Проверка:** как в T9 на боевых ID; `default_url` — `https://bookedup.live/pay`; триалов нет. Прод не изменился: ключей нет.

### - [ ] U4. Пользователь: боевые ключи

- [ ] Client token (`live_…`) и API key с правами только на то, что вызывает `src/billing/paddle.provider.ts`.
- [ ] Все одиннадцать `PADDLE_*` с `PADDLE_ENVIRONMENT=production` — в менеджер паролей. **На сервер пока не вписывать:**
      любой деплой включил бы оплату без шага с бесплатными бизнесами.

### - [ ] T17. Включение (с пользователем, за один присест)

До начала: T13–T16 отмечены, чек-лист «Запуск боевых платежей» в `docs/billing.md` пройден до пункта про `api.env`. Других
деплоев в это время нет. Каждую команду показать до запуска; всё — в `/opt/bookedup`.

- [ ] `./backup.sh`.
- [ ] Пользователь вписывает блок в `api.env`. Проверить, не печатая значений: `grep -c '^PADDLE_' api.env` — 11;
      `grep -c '^PADDLE_ENVIRONMENT=production$' api.env` — 1.
- [ ] **Один раз за всю жизнь прода:**
      `docker compose exec -T postgres psql -U bookedup -d bookedup -c "UPDATE businesses SET billing_exempt = true WHERE created_at < now();"`,
      затем `SELECT count(*) FROM businesses WHERE NOT billing_exempt;` — 0.
- [ ] Сразу следом `docker compose up -d --wait api`.
- [ ] Куки, записи в хранилище и сторонние запросы на `/` и `/billing` — проверить ещё раз: с боевым токеном Paddle.js
      загружает ещё и ProfitWell, в песочнице (T13) его нет. Есть новые куки или записи — описать в разделе Cookies
      `privacy.md` фронта с новой датой и решить, нужно ли согласие.

**Проверка:** `smoke.sh` — всё `ok`; `GET /api/public/paddle` — 200, `production`, шесть планов с лимитами 2 / 8 / `null`; лендинг
показывает местную цену; старый бизнес в `/billing` бесплатен, запись открыта.
**Откат:** убрать блок `PADDLE_*` целиком, `docker compose up -d --wait api`. `UPDATE` при повторном включении **не** повторять:
он сделал бы бесплатными новых и платящих.
Если уже есть живые подписки: без блока webhook отвечает 404, а Paddle продолжает списывать. До отката решить с
пользователем, отменить их или оставить. После повторного включения повторить в Paddle → Notifications недоставленные
события и сверить статусы подписок с таблицей `subscriptions`: сама она не догонит.

### - [ ] U5. Пользователь: настоящая покупка

- [ ] Новый аккаунт и новый бизнес (созданные до запуска бесплатны и купить не могут), Starter на месяц, своя карта. Сумма
      в окне оплаты равна строке таблицы для страны, указанной в этом окне (её определяет IP, а не карта).

### - [ ] T18. Проверка покупки, возврат, закрытие эпика

**Файлы:** `docs/billing.md`, этот план, `2026-12-22-dev-stand.md`, `2026-12-24-regional-prices.md`.

- [ ] Уведомления Paddle доставлены с 200; `/billing` — активен Starter, предел 2; письмо со счётом пришло; портал открывается.
- [ ] С «да»: отменить подписку сразу, затем полный возврат. Возврат сам подписку не отменяет и в боевом аккаунте может
      ждать одобрения Paddle.
- [ ] Кабинет вернулся в `trial`; возврат виден в кабинете Paddle.
- [ ] Отметить чек-лист в `docs/billing.md` с датой запуска, у `UPDATE` дописать «выполнено, не повторять»; закрыть планы.

**Проверка:** в чек-листе нет пустых пунктов; в логах API за время покупки нет ошибок Paddle
(`docker compose logs --since 2h api`).
