import { createHash, randomBytes } from 'node:crypto';

import pg from 'pg';

// Test data for the manual test plan (BookedUp-front, docs/manual-test-plan.html). Local development only;
// how to use it: docs/qa.md.
//   npm run qa -- seed              three businesses, masters, schedules, a client with bookings (again → the same)
//   npm run qa -- clean             remove what seed made
//   npm run qa -- confirm [phone]   what the bot does when a client shares a contact (default +79990000001)
// Runs with plain `node` (type stripping), so it can't import from src/: the two token helpers repeat
// src/common/random-token.ts, which is what the API checks against.

const newRandomToken = () => randomBytes(32).toString('base64url');
const hashRandomToken = (token: string) => createHash('sha256').update(token).digest('hex');

function localOnly(): { databaseUrl: string; apiUrl: string } {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set: run through npm, which reads .env');
  if (process.env.NODE_ENV === 'production' || !/@(localhost|127\.0\.0\.1)[:/]/.test(databaseUrl))
    throw new Error('The QA scripts write test data: only against a local database');
  return { databaseUrl, apiUrl: `http://localhost:${process.env.PORT ?? '3000'}` };
}

async function withDb<T>(databaseUrl: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

// A fake Telegram chat per phone: the same phone is the same chat on every run.
const chatIdOf = (phone: string) => phone.replace(/\D/g, '');

const { databaseUrl, apiUrl } = localOnly();

const PASSWORD = 'qa-pass-1234';
const CLIENT = { name: 'Ира', phone: '+79990000001' };
const OTHER_CLIENT = { name: 'Анна', phone: '+79990000002' };

type Window = { weekdays: number[]; from: string; to: string; slotMinutes: number };
type GroupPlan = { title: string; weekdays: number[]; at: string; minutes: number; capacity: number };
type MasterPlan = { name: string } & ({ hours: Window[] } | { groups: GroupPlan[] });
type BusinessPlan = {
  owner: { name: string; email: string };
  business: { name: string; slug: string; timeZone: string };
  masters: MasterPlan[];
};

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

const PLANS: BusinessPlan[] = [
  {
    owner: { name: 'Олег Владелец', email: 'owner.qa@example.com' },
    business: { name: 'Студия Йога Плюс Центр', slug: 'yoga-plus-qa', timeZone: 'Europe/Moscow' },
    masters: [
      // Saturday is shorter than a weekday: switching days changes how many times there are (SlotPicker keepHeight).
      {
        name: 'Маша Мастер',
        hours: [
          { weekdays: WEEKDAYS, from: '09:00', to: '21:00', slotMinutes: 30 },
          { weekdays: [6], from: '10:00', to: '13:00', slotMinutes: 30 },
        ],
      },
      // Shares weekday afternoons with Masha: «Any free master» shows each of those times once.
      { name: 'Катя', hours: [{ weekdays: WEEKDAYS, from: '12:00', to: '18:00', slotMinutes: 60 }] },
      {
        name: 'Пётр',
        groups: [
          { title: 'Йога', weekdays: EVERY_DAY, at: '08:00', minutes: 60, capacity: 1 },
          { title: 'Футбол дети', weekdays: EVERY_DAY, at: '17:00', minutes: 60, capacity: 12 },
        ],
      },
      // No hours at all: listed, but greyed out with «No free time in the next 2 weeks».
      { name: 'Анна', hours: [] },
    ],
  },
  {
    // Only group masters, and the first by name has no time: the page must pick the second one.
    owner: { name: 'Борис', email: 'owner2.qa@example.com' },
    business: { name: 'Фитнес Б', slug: 'fitness-b-qa', timeZone: 'Europe/Moscow' },
    masters: [
      { name: 'Лена', groups: [] },
      {
        name: 'Олег Тренер',
        groups: [{ title: 'Пилатес', weekdays: [1, 2, 3, 4, 5, 6], at: '19:00', minutes: 60, capacity: 6 }],
      },
    ],
  },
  {
    // One master (no master field) in a zone far from any browser's (the zone line under the times).
    owner: { name: 'Ника', email: 'owner4.qa@example.com' },
    business: { name: 'Кабинет Ники', slug: 'solo-qa', timeZone: 'Pacific/Kiritimati' },
    masters: [{ name: 'Ника', hours: [{ weekdays: [1, 2, 3, 4, 5, 6], from: '10:00', to: '18:00', slotMinutes: 60 }] }],
  },
];

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

async function api<T>(
  method: string,
  path: string,
  cookie: string,
  body?: unknown,
): Promise<{ body: T; res: Response }> {
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return { body: (text ? JSON.parse(text) : undefined) as T, res };
}

// `name=value` of the account's session cookie (`sid`, or `__Host-sid` with a secure cookie).
const sessionCookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .find((c) => /^(__Host-)?sid=/.test(c));

async function seedBusiness(plan: BusinessPlan): Promise<{ id: string; staff: Record<string, string> }> {
  const signUp = await api<{ business: { id: string } }>('POST', '/auth/sign-up', '', {
    ...plan.owner,
    password: PASSWORD,
    locale: 'ru',
    business: plan.business,
  });
  const cookie = sessionCookieOf(signUp.res);
  if (!cookie) throw new Error('sign-up set no session cookie');
  const businessId = signUp.body.business.id;
  const staff: Record<string, string> = {};
  for (const master of plan.masters) {
    const base = `/businesses/${businessId}/staff`;
    const { body: created } = await api<{ id: string }>('POST', base, cookie, { name: master.name });
    staff[master.name] = created.id;
    if ('hours' in master) {
      const windows = master.hours.flatMap((w) =>
        w.weekdays.map((weekday) => ({
          weekday,
          startMinute: minutes(w.from),
          durationMinutes: minutes(w.to) - minutes(w.from),
          slotMinutes: w.slotMinutes,
          title: null,
        })),
      );
      if (windows.length > 0) await api('PUT', `${base}/${created.id}/weekly-windows`, cookie, { windows });
    } else {
      await api('PUT', `${base}/${created.id}/schedule-mode`, cookie, { mode: 'GROUPS' });
      for (const group of master.groups)
        await api('POST', `${base}/${created.id}/groups`, cookie, {
          title: group.title,
          description: null,
          weekdays: group.weekdays,
          startMinute: minutes(group.at),
          durationMinutes: group.minutes,
          capacity: group.capacity,
        });
    }
  }
  return { id: businessId, staff };
}

type Slot = {
  staffId: string;
  startsAt: string;
  endsAt: string;
  full: boolean;
  groupId: string | null;
  title: string | null;
};

// The free times of a master from tomorrow on (today's may have passed by the time the plan is run).
async function slotsOf(slug: string, staffId: string): Promise<Slot[]> {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const { body } = await api<Slot[]>(
    'GET',
    `/public/businesses/${slug}/slots?from=${day(1)}&to=${day(13)}&staffId=${staffId}`,
    '',
  );
  return body.filter((slot) => !slot.full);
}

// A booking as the client makes it on the page, under a session written straight to the table.
async function book(slug: string, client: typeof CLIENT, slot: Slot): Promise<string> {
  const token = newRandomToken();
  await withDb(databaseUrl, (db) =>
    db.query(
      `INSERT INTO client_sessions (token_hash, phone, chat_id, locale, expires_at)
       VALUES ($1, $2, $3, 'ru', now() + interval '1 hour')`,
      [hashRandomToken(token), client.phone, chatIdOf(client.phone)],
    ),
  );
  const { body } = await api<{ manageLink: string }>(
    'POST',
    `/public/businesses/${slug}/bookings`,
    `client=${token}; __Host-client=${token}`,
    {
      staffId: slot.staffId,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      groupId: slot.groupId ?? undefined,
      name: client.name,
    },
  );
  return body.manageLink;
}

async function reset(): Promise<void> {
  await withDb(databaseUrl, async (db) => {
    await db.query('DELETE FROM businesses WHERE slug = ANY($1)', [PLANS.map((p) => p.business.slug)]);
    await db.query('DELETE FROM users WHERE email = ANY($1)', [PLANS.map((p) => p.owner.email)]);
    await db.query('DELETE FROM client_sessions WHERE phone = ANY($1)', [[CLIENT.phone, OTHER_CLIENT.phone]]);
  });
}

// Everything goes through the running API (`npm run start:dev`), so the data is what the screens would have
// made; only the client's session is written to the table, because a real one needs the Telegram bot. It
// first deletes what it made before (its emails, slugs and phones).
async function seed(): Promise<void> {
  await reset();
  const [yoga] = await Promise.all(PLANS.map(seedBusiness));
  const slug = PLANS[0]!.business.slug;

  // Two bookings of Ира with Masha (her «My bookings», manage links), and Анна in tomorrow's one-seat «Йога» (full).
  const masha = await slotsOf(slug, yoga!.staff['Маша Мастер']!);
  const links = [await book(slug, CLIENT, masha[2]!), await book(slug, CLIENT, masha[masha.length - 4]!)];
  const yogaGroup = (await slotsOf(slug, yoga!.staff['Пётр']!)).find((slot) => slot.title === 'Йога');
  if (yogaGroup) await book(slug, OTHER_CLIENT, yogaGroup);

  console.log(`QA data is in (password for every owner: ${PASSWORD}).
${PLANS.map((p) => `  ${p.owner.email.padEnd(22)} ${p.business.name} → /book/${p.business.slug}`).join('\n')}
Client ${CLIENT.name} ${CLIENT.phone}: two bookings with Маша Мастер.
${links.map((link) => `  ${link}`).join('\n')}
Sign in as this client on the page: «Confirm phone in Telegram», then \`npm run qa -- confirm\`.
A client with no bookings yet: \`npm run qa -- confirm +79990000003\`.`);
}

// Confirms the newest waiting client login with this phone; the page that started it takes the session on
// its next poll.
async function confirm(phone: string): Promise<void> {
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new Error(`Not an E.164 phone: ${phone}`);
  const confirmed = await withDb(databaseUrl, async (db) => {
    const { rows } = await db.query<{ code: string }>(
      `UPDATE client_logins SET phone = $1, chat_id = $2, confirmed_at = now()
       WHERE id = (SELECT id FROM client_logins
                   WHERE confirmed_at IS NULL AND expires_at > now()
                   ORDER BY created_at DESC LIMIT 1)
       RETURNING code`,
      [phone, chatIdOf(phone)],
    );
    return rows[0];
  });

  console.log(
    confirmed
      ? `Confirmed ${phone}; the page showed code ${confirmed.code}. It signs in within a couple of seconds.`
      : 'No waiting login: press «Confirm phone in Telegram» on the page first (a login lives 10 minutes).',
  );
}

const [command = 'seed', arg] = process.argv.slice(2);
if (command === 'seed') await seed();
else if (command === 'clean') {
  await reset();
  console.log('Removed the QA data.');
} else if (command === 'confirm') await confirm(arg ?? CLIENT.phone);
else throw new Error(`Unknown command ${command}: seed, clean or confirm [phone]`);
