# Подтверждение email — бэк — план

Скоп прогона: B1–B4
Ветка эпика: epic/email-verification

> **Исполнителю (Sonnet):** одна задача = одна свежая сессия (`/clear` между ними), без субагентов. Сначала
> прочитай скиллы `back-auth`, `back-nest`, `back-prisma`, `back-api-contract`. Тесты сначала красные. Задача
> оказалась больше описанной — остановись и предложи разбиение. Проверка прошла — отметь галочку, закоммить, не пушь.

**Цель:** после регистрации на почту уходит ссылка; пока адрес не подтверждён, кабинет работает, но об этом
напоминает, а адрес с опечаткой можно исправить.

**Архитектура:** `EmailVerificationService` из `@nestjs/authentication` (своих токенов не пишем): приложение даёт
`EmailVerificationHandler` (письмо и отметка в `users`), токены лежат в `email_tokens` через уже готовый
`PrismaEmailTokenStore`. Образец — `src/auth/password-reset.*`.

**Спека:** этот файл, раздел «Решения».
**Парный план:** BookedUp-front `docs/plans/2026-12-25-email-verification-front.md`. Порядок выкладки — раздел
«Выкладка»: B1–B3, сразу за ними фронт, B4 отдельно и позже.

## Решения

1. Мягко: вход и кабинет не блокируются. Не подтверждён — ничего, кроме email-уведомлений команде, не выключается.
2. Ссылка, не код: `<APP_URL>/verify-email?token=…`, живёт 24 часа (значение пакета). Страница шлёт токен POST-ом
   (почтовые сканеры открывают GET-ссылки и сожгли бы её).
3. Колонка `users.email_verified_at timestamptz NULL`. Уже созданные аккаунты остаются неподтверждёнными.
4. `GET /me` отдаёт `confirmEmail: boolean` — «просить ли подтвердить»: адрес не подтверждён **и** письмо есть куда
   отправить (`mailer.isOn()` или `NODE_ENV !== 'production'`, там ссылка идёт в лог). В `userSchema` поле не
   добавляется.
5. Сменить адрес можно только с паролем. Если старый адрес был подтверждён, на него уходит уведомление о смене:
   иначе тот, кто знает пароль, увёл бы аккаунт незаметно. На неподтверждённый не пишем: там может быть чужой человек.
6. Успешный сброс пароля тоже подтверждает адрес: ссылка пришла на него. Своего кода не нужно —
   `PasswordResetService.reset()` сам вызывает `markVerified`, когда подключён `EmailVerificationHandler`.
7. Отправка письма никогда не роняет и не задерживает регистрацию и смену адреса (сбой — в лог). Повторная отправка,
   наоборот, ждёт письма и отдаёт ошибку: иначе человек увидит «Отправили», хотя письма нет.

## Review Focus

- Письмо не ушло (Resend упал) → регистрация всё равно 201, в логе предупреждение (тест в B1).
- Старая ссылка после смены адреса → 404, новый адрес не подтверждён (тест в B3).
- Повторный клик по использованной ссылке → 404; фронт при этом не должен пугать того, кто уже подтвердил (F1).
- Новый адрес занят, в другом регистре или с пробелами → 409 по полю `email`, старый не тронут (тест в B3).
- «Отправить ещё раз», когда адрес уже подтверждён → 204 и никакого письма (тест в B2).
- «Отправить ещё раз», когда Resend упал → ошибка, а не 204 (тест в B2).
- Интеграционные тесты не шлют настоящих писем, даже если в локальном `.env` есть `RESEND_API_KEY` (B1, шаг 1).

## Задачи

### - [x] B1. Колонка, письмо при регистрации, подтверждение по ссылке

**Файлы:** `prisma/schema.prisma`, новая миграция `…_email_verified_at`, новые `src/auth/email-verification.handler.ts`,
`email-verification-mail.ts`, `email-verification.controller.ts`, `email-verification.schema.ts`,
`src/auth/auth.module.ts`, `src/app.module.ts`, `src/account/session-starter.ts`,
новый `test/email-verification.int-spec.ts`, `test/test-app.ts`, `test/password-reset.int-spec.ts`.

**Отдаёт дальше:** `User.emailVerifiedAt: Date | null`; письмо шлётся вызовом `EmailVerificationService.send({ id, email })`.

1. До всего остального: `createTestApp()` подменяет `Mailer` через `overrideProvider` наследником, у которого `send`
   возвращает `'sent'` и никуда не ходит (`isOn` настоящий). Не `vi.spyOn`: его снимет `vi.restoreAllMocks()`. Иначе
   каждая регистрация в тестах отправит письмо через Resend с ключом из локального `.env`.
2. Тесты (приёмы — из `password-reset.int-spec.ts`, письмо отправляется после ответа → `vi.waitFor`):
   - `'sign-up mails a link in the account’s language'`: для `locale: 'ru'` одно письмо, в тексте
     `/\/verify-email\?token=[A-Za-z0-9_-]{43}/` и кириллица.
   - `'an invitation’s sign-up mails one too'`.
   - `'sign-up answers 201 when the letter fails'`: `send` отклоняется.
   - `'POST /auth/email-verification/confirm verifies once'`: 204, `emailVerifiedAt` не null; тот же токен ещё раз →
     404 `code: 'verifyLinkInvalid'`; мусорный токен → 400.
   - `'a password reset confirms the address'` (в `password-reset.int-spec.ts`); `updatePassword` не трогать (решение 6).
3. Схемы и контроллер: `@Public()`, `POST /auth/email-verification/confirm { token }` → 204 / 400 / 404,
   `@Throttle` 30 за 15 минут, Swagger как у `password-reset/confirm`.
4. `class EmailVerificationByMail extends EmailVerificationHandler`: `send(link)` — как у `PasswordResetByMail`
   (язык аккаунта, лог вне production); `markVerified(userId, email)` — один `updateMany` с `where: { id, email }`,
   возвращает `count === 1`. Тексты en/ru в `email-verification-mail.ts`: что это BookedUp, ссылка на сутки,
   «если это не вы — не нажимайте».
5. `app.module.ts`: `emailVerification: { url: appLink(APP_URL, 'verify-email') }` рядом с `passwordReset`.
6. `SessionStarter.start` — единственное общее место обеих регистраций: вызывает `send(user)` без `await`, с
   `.catch` в `logger.warn({ err, userId }, …)`. Поправить комментарий класса.
7. `password-reset.int-spec.ts`: письмо регистрации теперь тоже попадает в мок. `lettersTo` фильтрует по
   `/reset-password`, а `signUp` и `askedFor` дожидаются письма с `/verify-email`: иначе оно придёт позже и заберёт
   `mockReturnValueOnce` / `mockRejectedValueOnce` теста или увеличит `send.mock.calls.length`.

**Проверка:** `npm run test:int` целиком (регистрацией пользуются почти все файлы; если падают уведомления — проверить
в worktree без `.env`), `npm test`, `npm run typecheck`, `npm run lint`, `npm run format:check`.
**Коммит:** `feat(auth): a confirmation link at sign-up`.

### - [x] B2. `confirmEmail` в `GET /me` и повторная отправка

**Файлы:** `src/account/account.schema.ts`, `account.service.ts`, `me.controller.ts`, `account.module.ts`,
`test/email-verification.int-spec.ts`, точные ожидания `GET /me` в других int-spec.

**Отдаёт дальше:** `Account.confirmEmail: boolean`; `POST /me/email/verification` → 204.

1. Тесты: `'GET /me asks to confirm until confirmed'` (`true`, после подтверждения `false`);
   `'never asks in production without mail'`; `'resends the link'` (второе письмо); `'sends nothing to a confirmed
address'` (204, писем не прибавилось); `'a failed resend is an error, not 204'`; без сессии → 401.
2. `confirmEmail` — по решению 4; в `userSelect` не добавлять.
3. Повторная отправка в `MeController` (`@Can.Anyone()` уже на классе), `@Throttle` 5 в час. `send` — с `await`, ошибку
   не глотать (решение 7).

**Проверка:** `npm run test:int -- email-verification session sign-up locale`, `typecheck`, `lint`, `format:check`.
**Коммит:** `feat(account): ask to confirm the email, resend the link`.

### - [x] B3. Смена email

**Файлы:** `src/account/account.schema.ts`, `account.service.ts`, `me.controller.ts`, новый
`src/account/email-changed-mail.ts`, `test/email-verification.int-spec.ts`.

**Отдаёт дальше:** `PUT /me/email { email, password }` → 204; 409 `{ code: 'conflict', field: 'email' | 'password' }`.

1. Тесты:
   - `'changes the address, unverifies it and mails the new one'`: вход по новому адресу работает, по старому нет.
   - `'the link sent to the old address verifies nothing'`: 404, `emailVerifiedAt` null.
   - `'a wrong password changes nothing'`: 409 `field: 'password'` (не 401: фронт принял бы за конец сессии).
   - `'a taken address is 409'`: чужой адрес ЗАГЛАВНЫМИ и с пробелами → `field: 'email'`, свой не изменился.
   - `'the same address changes nothing'`: 204, подтверждение сохраняется, писем нет.
   - `'tells the old address when it was confirmed'`; неподтверждённому старому адресу письма нет.
   - `'a failed letter does not undo the change'`: 204, адрес новый.
2. Схема: `email` — `emailSchema`, `password` — `passwordSchema` из `src/auth/credentials.schema.js`. Пароль —
   `PasswordHasher.verify`; занятость — по `users_email_key` через `violatedUniqueConstraint`, как в
   `sign-up.service.ts`. `@Throttle` 5 за 15 минут. 409 и 400 в Swagger.
3. Порядок: пароль → тот же адрес (204, выйти) → один `update` с новым `email` и `emailVerifiedAt: null` → письма.
   Письма — без `await`, с `.catch` в лог, как в `SessionStarter`: ссылка на новый адрес и, если старый был подтверждён,
   уведомление на него через `Mailer` (en/ru по языку аккаунта; только когда `mailer.isOn()`): «адрес вашего аккаунта
   BookedUp изменён; если это не вы — напишите нам», без нового адреса в тексте. Адрес поддержки — как на фронте,
   `src/support.ts`.

**Проверка:** `npm run test:int -- email-verification session`, `typecheck`, `lint`, `format:check`.
**Коммит:** `feat(account): change the email`.

### - [x] B4. Уведомления только на подтверждённый адрес

**Отдельный PR; не мержить, пока фронт не выложен** (раздел «Выкладка»).

**Файлы:** `src/notifications/dispatcher.service.ts`, `test/notification-dispatch.int-spec.ts` (и другие int-spec, что
ждут писем команде), `.claude/skills/back-auth/SKILL.md`.

1. Тесты: `'no email to a member whose address is not confirmed'` (Telegram того же участника уходит).
   Старым тестам с письмами команде проставить `emailVerifiedAt`.
2. В диспетчере: `emailVerifiedAt` в `select` и `notifyEmail: user.notifyEmail && user.emailVerifiedAt !== null`.
   `recipients.ts` не трогать.
3. В `back-auth` — пункт о подтверждении email рядом с пунктом о сбросе пароля.

**Проверка:** `npm test`, `npm run test:int`, `typecheck`, `lint`, `format:check`, `build`.
**Коммит:** `feat(notifications): email only confirmed addresses`.

## Выкладка

1. B1–B3, сразу за ними фронт (F1–F4): до F1 ссылка из письма ведёт на несуществующую страницу.
2. B4 — через одну-две недели после фронта. Старые аккаунты не подтверждены (решение 3): выйди B4 раньше, письма о
   записях у них молча пропали бы, а подтвердить адрес было бы негде.

- В `/opt/bookedup/api.env` на сервере заданы `RESEND_API_KEY` и `MAIL_FROM`. Без них `confirmEmail` всегда
  `false` и письма не уходят.

## Не делаем

- Блокировку кабинета, коды из письма, защиту от временной почты, напоминания письмом.
- Смену уже подтверждённого адреса в интерфейсе: кнопка есть только в плашке. `PUT /me/email` это умеет, экран — потом.
