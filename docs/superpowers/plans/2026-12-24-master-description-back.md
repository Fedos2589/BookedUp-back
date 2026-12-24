# Описание мастера — бэк — план

> **Исполнителю (Sonnet):** одна задача = одна свежая сессия (`/clear` между ними). Работай сам, без субагентов.
> Задача оказалась больше описанной — остановись и предложи разбиение, не дожимай. Проверка прошла — отметь
> галочку, закоммить, не пушь.

**Цель:** у мастера есть короткое необязательное описание, которое клиент видит при записи: «Крытый корт, хард»,
«Стрижки и окрашивание, 10 лет опыта».

**Парный план:** BookedUp-front `docs/plans/2026-12-24-master-description-front.md`. Порядок: бэк мержится и
выкладывается первым (новое поле в ответах старому фронту не мешает).

## Решения

1. Одно текстовое поле `description` у `Staff`, до **150** символов. Не набор характеристик («покрытие»,
   «крытый») и без фильтров: сервис не только для кортов.
2. Нет описания = `null`. Пустая строка и пробелы в запросе становятся `null`.
3. В `PATCH` поля нет — описание не меняется; `null` или `''` — стирается.
4. Права те же, что на имя мастера (`authorizeChangeOf`). Новых ролей и ручек нет.
5. Описание публичное: его отдаёт страница записи без входа.
6. У бизнеса описания в этом плане нет.

## Задачи

### - [ ] B1. Поле в базе и в API команды

**Файлы:** `prisma/schema.prisma`, новая миграция `prisma/migrations/<время>_staff_description/migration.sql`,
`src/staff/staff.schema.ts`, `src/staff/staff.service.ts`, `src/staff/staff.controller.ts`,
`test/staff.int-spec.ts`.

1. Тесты в `test/staff.int-spec.ts` (сначала красные):
   - `'keeps a description, trimmed; none is null'`: `POST { name: 'Court 1', description: ' Indoor, hard ' }` →
     201, `description: 'Indoor, hard'`; `POST { name: 'Court 2' }` и `POST { name: 'Court 3', description: '  ' }` →
     `description: null`; `GET` списка отдаёт те же значения.
   - `'changes and clears a description, and leaves it alone when not sent'`: `PATCH { description: 'Clay' }` →
     `'Clay'`; затем `PATCH { name: 'Court A' }` → по-прежнему `'Clay'`; `PATCH { archived: true }` → `'Clay'`;
     `PATCH { description: '' }` → `null`; снова `'Clay'`, затем `PATCH { description: null }` → `null`.
   - `'refuses a description over 150 characters'`: 151 символ → 400 и в `POST`, и в `PATCH`; 150 → успех.
   - В существующем точном ожидании списка (рядом с `scheduleMode: 'HOURS'`) добавить `description: null`.
2. `Staff.description String?` с комментарием `///`: что это текст для клиентов на странице записи, `null` = не задано.
3. Миграция: колонка `"description" TEXT` и `CONSTRAINT "staff_description" CHECK (char_length("description") BETWEEN 1 AND 150)`.
   Имя папки — позже `20261224054747_terms_acceptance`. `NULL` проверку проходит, отдельного условия не нужно.
4. `staff.schema.ts`: в `staffSchema` — `description: z.string().nullable()` с `.describe(…)`; в `createStaffSchema` —
   `blankIsNone(150)`; в `updateStaffSchema` — `blankIsNone(150).optional()`. `blankIsNone` уже есть в
   `src/clients/clients.schema.ts`. Проверено на установленном zod: с `.optional()` пропущенное поле остаётся
   пропущенным, а не превращается в `null`.
5. `staff.service.ts`: `description: true` в `staffSelect`; `update` берёт `description` из тела и передаёт в `data`
   рядом с `name` (`undefined` Prisma не трогает, `null` стирает).
6. В `staff.controller.ts` поправить описание ответа `PATCH`: теперь это не только «Renamed, archived or brought back».

**Проверка:** `npm run test:int -- staff schema`, `npm run typecheck`, `npm run lint`, `npm run format:check`.
**Коммит:** `feat(staff): a description clients see`.

### - [ ] B2. Описание на публичной странице и в QA-данных

**Файлы:** `src/public-booking/public-booking.schema.ts`, `src/public-booking/public-booking.service.ts`,
`test/public-booking.int-spec.ts`, `scripts/qa.ts`.

1. Тест `'answers the business and its live masters by name, without a session'`: Adam создаётся с
   `description: 'Indoor, hard'`, Zoe без него; в ответе у мастеров `description: 'Indoor, hard'` и `description: null`.
2. `publicBusinessSchema.masters[]` получает `description: z.string().nullable()` с `.describe(…)`; `select` мастеров в
   `business()` — `description: true`. Больше нигде в публичном API мастера списком не отдаются.
3. `scripts/qa.ts`: у плана мастера необязательное `description`, уходит в `POST …/staff`. Заполнить у «Маша Мастер»
   («Стрижки и окрашивание, 10 лет опыта»), у «Анна» (без часов: на экране будут видны сразу описание и «нет времени»)
   и у «Ника» (единственный мастер, поля выбора нет). У «Катя» не заполнять. Группе «Футбол дети» дать описание из
   пяти строк (сейчас у всех групп `description: null`): оно нужно фронтовой задаче F5.

**Проверка:** `npm run test:int -- public-booking`, `npm run typecheck`, `npm run lint`, `npm run format:check`,
`npm test`; на локальном бэке `npm run qa` проходит, и `GET /public/businesses/solo-qa` отдаёт описание Ники.
**Коммит:** `feat(public-booking): masters with their description`.

## Не делаем

- Характеристики с фильтрами, фото мастера, описание бизнеса.
- Описание в уведомлениях и в ответах о записи (`staffName` хватает).
