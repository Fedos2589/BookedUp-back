import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bookAsClient, nextMonday, signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});

// The next Monday within the month ahead; the master works 10:00–13:00 Moscow time in hourly slots (07:00Z, 08:00Z, 09:00Z).
const monday = nextMonday();
const slot = (index: number) => ({
  startsAt: `${monday}T${String(7 + index).padStart(2, '0')}:00:00.000Z`,
  endsAt: `${monday}T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
});
const newPhone = () => `+7999${randomUUID().replace(/\D/g, '').padEnd(7, '1').slice(0, 7)}`;

const setUp = async () => {
  const owner = await signUpOwner(app);
  const { id: businessId, slug } = owner.business;
  const staffId = (
    await request(app.getHttpServer())
      .post(`/businesses/${businessId}/staff`)
      .set('Cookie', owner.cookie)
      .send({ name: 'Anna' })
      .expect(201)
  ).body.id as string;
  await request(app.getHttpServer())
    .put(`/businesses/${businessId}/staff/${staffId}/weekly-windows`)
    .set('Cookie', owner.cookie)
    .send({ windows: [{ weekday: 1, startMinute: 600, durationMinutes: 180, slotMinutes: 60, title: null }] })
    .expect(200);
  const phone = newPhone();
  const body = (index: number, extra = {}) => ({ staffId, ...slot(index), name: 'Vera', phone, ...extra });
  const book = (payload: Record<string, unknown>, key?: string) =>
    bookAsClient(app, slug, payload, key === undefined ? {} : { 'Idempotency-Key': key });
  const count = () => app.get(PrismaService).appointment.count({ where: { businessId } });
  return { book, body, count, staffId };
};

describe('POST public bookings with an Idempotency-Key', () => {
  it('answers a double click with the same booking, makes one, and gives the link of the last answer', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();

    const first = await book(body(0), key).expect(201);
    const second = await book(body(0), key).expect(201);

    expect(second.body.booking).toEqual(first.body.booking);
    expect(await count()).toBe(1);
    // A token is stored as a hash only, so the repeat has its own: the booking answers to the link it was last given.
    const tokenOf = (res: { body: { manageLink: string } }) => res.body.manageLink.split('/').pop();
    expect(tokenOf(second)).not.toBe(tokenOf(first));
    await request(app.getHttpServer())
      .get(`/public/bookings/${tokenOf(second)}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/public/bookings/${tokenOf(first)}`)
      .expect(404);
  });

  it('answers two simultaneous requests with one booking and the same response', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();

    const [a, b] = await Promise.all([book(body(0), key), book(body(0), key)]);

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.booking).toEqual(a.body.booking);
    expect(await count()).toBe(1);
  });

  it('repeats a booking made without naming a master', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    const anyMaster = { ...body(0), staffId: undefined };

    const first = await book(anyMaster, key).expect(201);
    const second = await book(anyMaster, key).expect(201);

    expect(second.body.booking).toEqual(first.body.booking);
    expect(await count()).toBe(1);
  });

  it('answers a repeat that looked for the key just before the first request committed', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    const anyMaster = { ...body(0), staffId: undefined };
    const first = await book(anyMaster, key).expect(201);
    // The repeat's first look at the key finds nothing; by the time it looks for a master the slot is taken.
    const replayOf = vi.spyOn(app.get(IdempotencyService), 'replayOf').mockResolvedValueOnce(undefined);

    const second = await book(anyMaster, key).expect(201);
    replayOf.mockRestore();

    expect(second.body.booking).toEqual(first.body.booking);
    expect(await count()).toBe(1);
  });

  it('answers 422 to the same key with another body', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    await book(body(0), key).expect(201);

    const res = await book(body(1), key).expect(422);

    expect(res.body).toMatchObject({ statusCode: 422, code: 'idempotencyKeyReused' });
    expect(await count()).toBe(1);
  });

  it('does not give a booking and its manage link to another phone that sends the same key and body', async () => {
    const { book, body } = await setUp();
    const key = randomUUID();
    const first = await book(body(0), key).expect(201);

    const other = await book(body(0, { phone: newPhone() }), key).expect(422);

    expect(JSON.stringify(other.body)).not.toContain(first.body.manageLink);
  });

  it('keeps no key when the slot is taken, so the same key can book another time', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    await book(body(0, { phone: newPhone() })).expect(201);

    await book(body(0), key).expect(409);
    await book(body(1), key).expect(201);

    expect(await count()).toBe(2);
  });

  it('answers 400 to a key longer than 255 and still books without a key', async () => {
    const { book, body } = await setUp();

    await book(body(0), 'x'.repeat(256)).expect(400);
    await book(body(0)).expect(201);
  });
});
