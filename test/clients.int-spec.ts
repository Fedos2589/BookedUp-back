import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { MockInstance } from 'vitest';
import type { App } from 'supertest/types.js';

import { TelegramClient } from '../src/notifications/channels/telegram.client.js';
import { TelegramUpdatesService } from '../src/notifications/telegram-updates.service.js';
import { hashRandomToken } from '../src/common/random-token.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { memberOf, signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

const http = () => request(app.getHttpServer());

const clientsUrl = (businessId: string) => `/businesses/${businessId}/clients`;

// Random, not a clock: test files run in parallel against one database.
const phone = () => `+7${randomUUID().replace(/\D/g, '').padEnd(10, '0').slice(0, 10)}`;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

const setUp = async () => {
  const owner = await signUpOwner(app);
  const businessId = owner.business.id;
  const url = clientsUrl(businessId);
  const create = (body: object) => http().post(url).set('Cookie', owner.cookie).send(body);
  const list = (query: object = {}) => http().get(url).set('Cookie', owner.cookie).query(query);
  const holder = async (name: string, number = phone()) =>
    (await create({ name, phone: number }).expect(201)).body as { id: string; name: string; phone: string };
  return { owner, businessId, create, list, holder };
};

describe('creating a client', () => {
  it('creates a holder with a phone and a dependent with a guardian', async () => {
    const { create, holder } = await setUp();
    const mother = await holder('Olga');

    const res = await create({ name: 'Masha', guardianId: mother.id, note: '  likes drawing ' }).expect(201);

    expect(res.body).toMatchObject({
      name: 'Masha',
      phone: null,
      guardianId: mother.id,
      guardian: { id: mother.id, name: 'Olga', phone: mother.phone },
      note: 'likes drawing',
      noShowCount: 0,
    });
  });

  it('answers 409 phoneTaken with the holder of the phone', async () => {
    const { create, holder } = await setUp();
    const mother = await holder('Olga');

    const res = await create({ name: 'Someone else', phone: mother.phone }).expect(409);

    expect(res.body).toMatchObject({ statusCode: 409, code: 'phoneTaken', clientId: mother.id });
  });

  it('gives one 201 and one 409 to two requests with one phone at once', async () => {
    const { create } = await setUp();
    const number = phone();

    const statuses = (await Promise.all([create({ name: 'A', phone: number }), create({ name: 'B', phone: number })]))
      .map((res) => res.status)
      .sort((a, b) => a - b);

    expect(statuses).toEqual([201, 409]);
  });

  it('answers 409 notHolder for a dependent as a guardian', async () => {
    const { create, holder } = await setUp();
    const kid = (await create({ name: 'Masha', guardianId: (await holder('Olga')).id }).expect(201)).body as {
      id: string;
    };

    const res = await create({ name: 'Baby', guardianId: kid.id }).expect(409);

    expect(res.body).toMatchObject({ statusCode: 409, code: 'notHolder' });
  });

  it('answers 404 for a guardian of another business and creates nothing', async () => {
    const { create, list } = await setUp();
    const stranger = await setUp();
    const theirs = await stranger.holder('Their mother');

    await create({ name: 'Masha', guardianId: theirs.id }).expect(404);

    expect((await list().expect(200)).body).toMatchObject({ items: [], total: 0 });
  });

  it('refuses a body that has both or neither of phone and guardianId, or a bad value', async () => {
    const { create, holder } = await setUp();
    const mother = await holder('Olga');

    await create({ name: 'X', phone: phone(), guardianId: mother.id }).expect(400);
    await create({ name: 'X' }).expect(400);
    await create({ name: '  ', phone: phone() }).expect(400);
    await create({ name: 'X'.repeat(101), phone: phone() }).expect(400);
    await create({ name: 'X', phone: '0812345678' }).expect(400);
    await create({ name: 'X', phone: phone(), note: 'n'.repeat(2001) }).expect(400);
  });
});

describe('finding clients', () => {
  it('gives the holder of a phone and their dependents, holder first', async () => {
    const { create, list, holder } = await setUp();
    await holder('Zed, someone else');
    const mother = await holder('Olga');
    await create({ name: 'Vanya', guardianId: mother.id }).expect(201);
    await create({ name: 'Anya', guardianId: mother.id }).expect(201);

    const res = await list({ phone: mother.phone }).expect(200);

    expect(res.body.items.map((c: { name: string }) => c.name)).toEqual(['Olga', 'Anya', 'Vanya']);
    expect(res.body.total).toBe(3);
  });

  it('finds by a part of the name in any case, and by digits of a phone, dependents through their guardian', async () => {
    const { create, list, holder } = await setUp();
    const mother = await holder('Anna Petrova');
    await create({ name: 'Masha', guardianId: mother.id }).expect(201);
    await holder('Boris');
    const names = async (q: string) =>
      ((await list({ q }).expect(200)).body.items as { name: string }[]).map((c) => c.name);

    expect(await names('PETRO')).toEqual(['Anna Petrova']);
    expect(await names(mother.phone.slice(-6))).toEqual(['Anna Petrova', 'Masha']);
    expect(await names('nobody')).toEqual([]);
  });

  it('finds a holder by a phone typed with the Russian 8 instead of +7', async () => {
    const { list, holder } = await setUp();
    const anna = await holder('Anna');
    const digits = anna.phone.replace(/\D/g, '');
    const typed = `8 ${digits.slice(1, 4)} ${digits.slice(4, 8)}`;

    const found = (await list({ q: typed }).expect(200)).body.items as { name: string }[];

    expect(found.map((c) => c.name)).toEqual(['Anna']);
  });

  it('pages by limit and offset with the total of all matches', async () => {
    const { list, holder } = await setUp();
    for (const name of ['Cora', 'Anna', 'Boris']) await holder(name);

    const first = (await list({ limit: 1 }).expect(200)).body;
    const rest = (await list({ limit: 5, offset: 1 }).expect(200)).body;

    expect(first.items.map((c: { name: string }) => c.name)).toEqual(['Anna']);
    expect(first.total).toBe(3);
    expect(rest.items.map((c: { name: string }) => c.name)).toEqual(['Boris', 'Cora']);
    await list({ limit: 0 }).expect(400);
    await list({ limit: 101 }).expect(400);
    await list({ q: 'q'.repeat(101) }).expect(400);
  });

  it("does not show another business's clients, even by phone", async () => {
    const { list } = await setUp();
    const stranger = await setUp();
    const theirs = await stranger.holder('Their client');

    expect((await list({ phone: theirs.phone }).expect(200)).body).toMatchObject({ items: [], total: 0 });
    expect((await list({ q: 'Their' }).expect(200)).body).toMatchObject({ items: [], total: 0 });
  });

  it('counts the no-shows of every client', async () => {
    const { businessId, list, holder } = await setUp();
    const olga = await holder('Olga');
    const prisma = app.get(PrismaService);
    const staff = await prisma.staff.create({ data: { businessId, name: 'Anna' }, select: { id: true } });
    const visit = (day: number, status: 'NO_SHOW' | 'DONE') =>
      prisma.appointment.create({
        data: {
          businessId,
          staffId: staff.id,
          clientId: olga.id,
          startsAt: new Date(Date.UTC(2030, 0, day, 10)),
          endsAt: new Date(Date.UTC(2030, 0, day, 11)),
          status,
          clientName: 'Olga',
          clientPhone: olga.phone,
        },
      });
    await visit(1, 'NO_SHOW');
    await visit(2, 'NO_SHOW');
    await visit(3, 'DONE');

    const res = await list({ phone: olga.phone }).expect(200);

    expect(res.body.items[0]).toMatchObject({ id: olga.id, noShowCount: 2 });
  });
});

describe('the card of a client', () => {
  const seedVisits = async (businessId: string, client: { id: string; phone: string }) => {
    const prisma = app.get(PrismaService);
    const staff = await prisma.staff.create({ data: { businessId, name: 'Anna' }, select: { id: true } });
    const visit = (day: number, status: 'NO_SHOW' | 'DONE' | 'CANCELLED') =>
      prisma.appointment.create({
        data: {
          businessId,
          staffId: staff.id,
          clientId: client.id,
          startsAt: new Date(Date.UTC(2030, 0, day, 10)),
          endsAt: new Date(Date.UTC(2030, 0, day, 11)),
          status,
          clientName: 'Olga',
          clientPhone: client.phone,
        },
      });
    await visit(1, 'NO_SHOW');
    await visit(2, 'DONE');
    await visit(3, 'DONE');
    await visit(4, 'CANCELLED');
  };

  it('lists the dependents by name and counts the visits and the no-shows', async () => {
    const { owner, businessId, create, holder } = await setUp();
    const olga = await holder('Olga');
    await create({ name: 'Vanya', guardianId: olga.id }).expect(201);
    await create({ name: 'Anya', guardianId: olga.id }).expect(201);
    await seedVisits(businessId, olga);

    const res = await http()
      .get(`${clientsUrl(businessId)}/${olga.id}`)
      .set('Cookie', owner.cookie)
      .expect(200);

    expect(res.body).toMatchObject({
      id: olga.id,
      name: 'Olga',
      noShowCount: 1,
      visitCount: 2,
      dependents: [{ name: 'Anya' }, { name: 'Vanya' }],
    });
  });

  describe('on Telegram', () => {
    const cardOf = async (owner: { cookie: string }, businessId: string, id: string) =>
      (
        await http()
          .get(`${clientsUrl(businessId)}/${id}`)
          .set('Cookie', owner.cookie)
          .expect(200)
      ).body as {
        telegram: { username: string | null } | null;
      };
    const channel = (businessId: string, clientId: string, data: object = {}) =>
      app.get(PrismaService).clientChannel.create({
        data: { businessId, clientId, kind: 'TELEGRAM', address: randomUUID(), locale: 'en', ...data },
      });

    it('is null for a client with no Telegram channel', async () => {
      const { owner, businessId, holder } = await setUp();
      const olga = await holder('Olga');

      expect((await cardOf(owner, businessId, olga.id)).telegram).toBeNull();
    });

    it('gives the username of the channel, or null when the person has none', async () => {
      const { owner, businessId, holder } = await setUp();
      const ira = await holder('Ira');
      const olga = await holder('Olga');
      await channel(businessId, ira.id, { username: 'ira_q' });
      await channel(businessId, olga.id);

      expect((await cardOf(owner, businessId, ira.id)).telegram).toEqual({ username: 'ira_q' });
      expect((await cardOf(owner, businessId, olga.id)).telegram).toEqual({ username: null });
    });

    it('is null when the channel is switched off, and ignores other kinds of channel', async () => {
      const { owner, businessId, holder } = await setUp();
      const olga = await holder('Olga');
      await channel(businessId, olga.id, { username: 'olga', disabledAt: new Date() });
      await app.get(PrismaService).clientChannel.create({
        data: { businessId, clientId: olga.id, kind: 'WHATSAPP', address: '+79990001122', locale: 'en' },
      });

      expect((await cardOf(owner, businessId, olga.id)).telegram).toBeNull();
    });

    it('takes the username from the newest channel that is on', async () => {
      const { owner, businessId, holder } = await setUp();
      const olga = await holder('Olga');
      await channel(businessId, olga.id, { username: 'old', createdAt: new Date('2030-01-01') });
      await channel(businessId, olga.id, { username: 'new', createdAt: new Date('2030-02-01') });
      await channel(businessId, olga.id, {
        username: 'off',
        createdAt: new Date('2030-03-01'),
        disabledAt: new Date(),
      });

      expect((await cardOf(owner, businessId, olga.id)).telegram).toEqual({ username: 'new' });
    });

    describe('connected through the bot', () => {
      let call: MockInstance<TelegramClient['call']>;
      beforeEach(() => {
        call = vi.spyOn(app.get(TelegramClient), 'call').mockResolvedValue({});
      });
      afterEach(() => call.mockRestore());

      const connect = async (businessId: string, clientId: string, from: object, chat: number) => {
        const prisma = app.get(PrismaService);
        const staff = await prisma.staff.create({ data: { businessId, name: 'Anna' }, select: { id: true } });
        const startsAt = new Date(Date.now() + 7 * 86_400_000);
        const appointment = await prisma.appointment.create({
          data: {
            businessId,
            staffId: staff.id,
            clientId,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 3_600_000),
            status: 'BOOKED',
            clientName: 'Ira',
            clientPhone: '+79990001122',
          },
        });
        const token = randomUUID();
        await prisma.channelLinkToken.create({
          data: {
            tokenHash: hashRandomToken(token),
            businessId,
            appointmentId: appointment.id,
            locale: 'en',
            manageLink: 'https://example.com/m',
            expiresAt: new Date(Date.now() + 600_000),
          },
        });
        await app
          .get(TelegramUpdatesService)
          .handleUpdate({ message: { text: `/start ${token}`, chat: { id: chat, type: 'private' }, from } });
      };

      it('stores the username Telegram sends, and drops it when the person has none', async () => {
        const { owner, businessId, holder } = await setUp();
        const ira = await holder('Ira');
        const chat = Math.floor(Math.random() * 1_000_000_000) + 1;

        await connect(businessId, ira.id, { id: chat, username: 'ira_q' }, chat);
        expect((await cardOf(owner, businessId, ira.id)).telegram).toEqual({ username: 'ira_q' });

        // The same chat, a new booking, the username changed.
        await connect(businessId, ira.id, { id: chat, username: 'ira_new' }, chat);
        expect((await cardOf(owner, businessId, ira.id)).telegram).toEqual({ username: 'ira_new' });

        await connect(businessId, ira.id, { id: chat }, chat);
        expect((await cardOf(owner, businessId, ira.id)).telegram).toEqual({ username: null });
      });
    });
  });

  it("answers 404 for another business's client, on the card and on editing", async () => {
    const { owner, businessId } = await setUp();
    const stranger = await setUp();
    const theirs = await stranger.holder('Their client');
    const url = `${clientsUrl(businessId)}/${theirs.id}`;

    await http().get(url).set('Cookie', owner.cookie).expect(404);
    await http().patch(url).set('Cookie', owner.cookie).send({ name: 'Mine now' }).expect(404);
    await http()
      .get(`${clientsUrl(businessId)}/${randomUUID()}`)
      .set('Cookie', owner.cookie)
      .expect(404);
  });
});

describe('editing a client', () => {
  const setUpWithBooking = async () => {
    const set = await setUp();
    const olga = await set.holder('Olga');
    const prisma = app.get(PrismaService);
    const staff = await prisma.staff.create({
      data: { businessId: set.businessId, name: 'Anna' },
      select: { id: true },
    });
    const booking = await prisma.appointment.create({
      data: {
        businessId: set.businessId,
        staffId: staff.id,
        clientId: olga.id,
        startsAt: new Date('2030-01-01T10:00:00Z'),
        endsAt: new Date('2030-01-01T11:00:00Z'),
        clientName: 'Olga',
        clientPhone: olga.phone,
      },
    });
    const patch = (id: string, body: object) =>
      http()
        .patch(`${clientsUrl(set.businessId)}/${id}`)
        .set('Cookie', set.owner.cookie)
        .send(body);
    return { ...set, olga, booking, patch, prisma };
  };

  it('changes the name, the phone and the note, and leaves past bookings as they were', async () => {
    const { olga, booking, patch, prisma } = await setUpWithBooking();
    const number = phone();

    const res = await patch(olga.id, { name: ' Olga P. ', phone: number, note: ' call after 5 ' }).expect(200);

    expect(res.body).toMatchObject({ name: 'Olga P.', phone: number, note: 'call after 5' });
    expect(await prisma.appointment.findUniqueOrThrow({ where: { id: booking.id } })).toMatchObject({
      clientName: 'Olga',
      clientPhone: olga.phone,
    });
  });

  it('clears the note with null or a blank, and leaves what is not given', async () => {
    const { olga, patch } = await setUpWithBooking();
    await patch(olga.id, { note: 'first' }).expect(200);

    expect((await patch(olga.id, { name: 'Olga 2' }).expect(200)).body).toMatchObject({ note: 'first' });
    expect((await patch(olga.id, { note: null }).expect(200)).body).toMatchObject({ note: null, name: 'Olga 2' });
    await patch(olga.id, { note: 'again' }).expect(200);
    expect((await patch(olga.id, { note: '  ' }).expect(200)).body).toMatchObject({ note: null });
  });

  it('answers 409 phoneTaken for the phone of another holder, and accepts its own', async () => {
    const { olga, holder, patch } = await setUpWithBooking();
    const boris = await holder('Boris');

    const res = await patch(olga.id, { phone: boris.phone }).expect(409);

    expect(res.body).toMatchObject({ code: 'phoneTaken', clientId: boris.id });
    await patch(olga.id, { phone: olga.phone }).expect(200);
  });

  it('answers 409 notHolder for a phone on a dependent', async () => {
    const { olga, create, patch } = await setUpWithBooking();
    const kid = (await create({ name: 'Masha', guardianId: olga.id }).expect(201)).body as { id: string };

    const res = await patch(kid.id, { phone: phone() }).expect(409);

    expect(res.body).toMatchObject({ code: 'notHolder' });
    await patch(kid.id, { name: 'Maria' }).expect(200);
  });

  it('refuses fields it does not know and values that are too long', async () => {
    const { olga, patch } = await setUpWithBooking();

    await patch(olga.id, { guardianId: randomUUID() }).expect(400);
    await patch(olga.id, { phone: null }).expect(400);
    await patch(olga.id, { name: '' }).expect(400);
    await patch(olga.id, { name: 'X'.repeat(101) }).expect(400);
    await patch(olga.id, { note: 'n'.repeat(2001) }).expect(400);
  });
});

describe("a client's bookings", () => {
  it('gives the newest first, cancelled too; a master gets only their own, the owner all', async () => {
    const { owner, businessId, holder } = await setUp();
    const olga = await holder('Olga');
    const prisma = app.get(PrismaService);
    const master = await memberOf(app, businessId, 'MASTER');
    const mine = await prisma.staff.create({ data: { businessId, name: 'Mine', userId: master.userId } });
    const other = await prisma.staff.create({ data: { businessId, name: 'Other' } });
    const book = (staffId: string, day: number, status: 'DONE' | 'CANCELLED' = 'DONE') =>
      prisma.appointment.create({
        data: {
          businessId,
          staffId,
          clientId: olga.id,
          startsAt: new Date(Date.UTC(2030, 0, day, 10)),
          endsAt: new Date(Date.UTC(2030, 0, day, 11)),
          status,
          clientName: 'Olga',
          clientPhone: olga.phone,
        },
      });
    await book(mine.id, 1);
    await book(other.id, 2);
    await book(mine.id, 3, 'CANCELLED');
    const url = `${clientsUrl(businessId)}/${olga.id}/appointments`;
    const days = (res: request.Response) =>
      (res.body.items as { startsAt: string }[]).map((each) => each.startsAt.slice(8, 10));

    const all = await http().get(url).set('Cookie', owner.cookie).expect(200);
    const own = await http().get(url).set('Cookie', master.cookie).expect(200);

    expect(days(all)).toEqual(['03', '02', '01']);
    expect(all.body.total).toBe(3);
    expect(all.body.items[0]).toMatchObject({ staffId: mine.id, status: 'CANCELLED', clientName: 'Olga' });
    expect(days(own)).toEqual(['03', '01']);
    expect(own.body.total).toBe(2);
    expect(
      (await http().get(url).query({ limit: 1, offset: 1 }).set('Cookie', owner.cookie).expect(200)).body,
    ).toMatchObject({
      total: 3,
    });
  });

  describe('by cursor', () => {
    const setUpHistory = async () => {
      const { owner, businessId, holder } = await setUp();
      const olga = await holder('Olga');
      const prisma = app.get(PrismaService);
      // A master each: two bookings of one master at one moment are what the database refuses.
      const book = async (startsAt: Date) => {
        const staff = await prisma.staff.create({ data: { businessId, name: 'Mine' } });
        return prisma.appointment.create({
          data: {
            businessId,
            staffId: staff.id,
            clientId: olga.id,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 1000),
            status: 'DONE',
            clientName: 'Olga',
            clientPhone: olga.phone,
          },
        });
      };
      const url = `${clientsUrl(businessId)}/${olga.id}/appointments`;
      const page = async (query: object) =>
        (await http().get(url).query(query).set('Cookie', owner.cookie).expect(200)).body as {
          items: { id: string }[];
          nextCursor?: string;
        };
      const bad = (cursor: string) => http().get(url).query({ cursor }).set('Cookie', owner.cookie);
      return { book, page, bad };
    };

    it('walks 3 pages of equal startsAt with no gaps and no repeats', async () => {
      const { book, page } = await setUpHistory();
      const sameTime = new Date(Date.UTC(2030, 0, 5, 10));
      // Five at one moment plus one earlier: ties are the hard part.
      const made = await Promise.all([1, 2, 3, 4, 5].map(() => book(sameTime)));
      const earlier = await book(new Date(Date.UTC(2030, 0, 4, 10)));

      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const res = await page({ limit: 2, ...(cursor && { cursor }) });
        seen.push(...res.items.map((each) => each.id));
        cursor = res.nextCursor;
        pages += 1;
      } while (cursor);

      expect(pages).toBe(3);
      expect(seen).toHaveLength(6);
      expect(new Set(seen).size).toBe(6);
      expect(seen.at(-1)).toBe(earlier.id);
      expect(new Set(seen.slice(0, 5))).toEqual(new Set(made.map((each) => each.id)));
    });

    it('does not repeat a row on page 2 when a booking appears after page 1', async () => {
      const { book, page } = await setUpHistory();
      for (const day of [1, 2, 3, 4]) await book(new Date(Date.UTC(2030, 0, day, 10)));

      const first = await page({ limit: 2 });
      await book(new Date(Date.UTC(2030, 0, 9, 10)));
      const second = await page({ limit: 2, cursor: first.nextCursor });

      const ids = new Set(first.items.map((each) => each.id));
      expect(second.items).toHaveLength(2);
      expect(second.items.every((each) => !ids.has(each.id))).toBe(true);
    });

    it('has no nextCursor on the last page, and 400 for a broken cursor', async () => {
      const { book, page, bad } = await setUpHistory();
      await book(new Date(Date.UTC(2030, 0, 1, 10)));

      expect((await page({ limit: 5 })).nextCursor).toBeUndefined();
      await bad('garbage').expect(400);
      // Decodes fine, but its id is no uuid: Postgres would refuse it, and that is a 500.
      await bad(
        Buffer.from(JSON.stringify({ startsAt: '2030-01-01T00:00:00Z', id: 'x' })).toString('base64url'),
      ).expect(400);
    });
  });

  it("answers 404 for another business's client", async () => {
    const { owner, businessId } = await setUp();
    const stranger = await setUp();
    const theirs = await stranger.holder('Their client');

    await http()
      .get(`${clientsUrl(businessId)}/${theirs.id}/appointments`)
      .set('Cookie', owner.cookie)
      .expect(404);
  });
});
