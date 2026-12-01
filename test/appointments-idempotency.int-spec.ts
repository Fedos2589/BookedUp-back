import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});

const http = () => request(app.getHttpServer());

// A Monday far ahead; the master works 10:00–13:00 Moscow time in hourly slots (07:00Z, 08:00Z, 09:00Z).
const slot = (index: number) => ({
  startsAt: `2030-01-07T${String(7 + index).padStart(2, '0')}:00:00.000Z`,
  endsAt: `2030-01-07T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
});

const setUp = async () => {
  const owner = await signUpOwner(app);
  const businessId = owner.business.id;
  const staffId = (
    await http().post(`/businesses/${businessId}/staff`).set('Cookie', owner.cookie).send({ name: 'Anna' }).expect(201)
  ).body.id as string;
  await http()
    .put(`/businesses/${businessId}/staff/${staffId}/weekly-windows`)
    .set('Cookie', owner.cookie)
    .send({ windows: [{ weekday: 1, startMinute: 600, durationMinutes: 180, slotMinutes: 60, title: null }] })
    .expect(200);
  const book = (body: object, key?: string) => {
    const req = http().post(`/businesses/${businessId}/appointments`).set('Cookie', owner.cookie);
    return (key === undefined ? req : req.set('Idempotency-Key', key)).send(body);
  };
  const body = (index: number, name = 'Olga') => ({
    staffId,
    ...slot(index),
    newClient: { name, phone: '+79990001122' },
  });
  const count = () => app.get(PrismaService).appointment.count({ where: { businessId } });
  return { book, body, count, businessId, staffId };
};

describe('POST appointments with an Idempotency-Key', () => {
  it('answers a double click with the same booking and makes one', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();

    const first = await book(body(0), key).expect(201);
    const second = await book(body(0), key).expect(201);

    expect(second.body).toEqual(first.body);
    expect(await count()).toBe(1);
  });

  it('answers a retry after a lost response with the booking, not a notFree', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    await book(body(1), key).expect(201);

    // Without the key the same request is refused: the slot is taken, and the phone is the client's by now.
    await book(body(1)).expect(409);
    await book(body(1), key).expect(201);

    expect(await count()).toBe(1);
  });

  it('answers two simultaneous requests with one key with one booking and the same response', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();

    const [a, b] = await Promise.all([book(body(0), key), book(body(0), key)]);

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body).toEqual(a.body);
    expect(await count()).toBe(1);
  });

  it('answers 422 to the same key with another body and books nothing more', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();
    await book(body(0), key).expect(201);

    const res = await book(body(1), key).expect(422);

    expect(res.body).toMatchObject({ statusCode: 422, code: 'idempotencyKeyReused' });
    expect(await count()).toBe(1);
  });

  it('keeps no key when the booking fails, so the same key can book later', async () => {
    const { book, body, count } = await setUp();
    const key = randomUUID();

    // A time nobody works at: 409, and the key goes with the rolled back transaction.
    const nobodyWorks = { ...body(0), startsAt: '2030-01-07T20:00:00.000Z', endsAt: '2030-01-07T21:00:00.000Z' };
    await book(nobodyWorks, key).expect(409);
    await book(body(0), key).expect(201);

    expect(await count()).toBe(1);
  });

  it('answers 400 to a key that is empty or longer than 255', async () => {
    const { book, body } = await setUp();

    await book(body(0), 'x'.repeat(256)).expect(400);
    await book(body(0), '').expect(400);
  });

  it('tells a repeat that finds the first request still running to retry after 3 seconds', async () => {
    const { book, body, count, businessId } = await setUp();
    const key = randomUUID();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const hasKey = new Promise<void>((resolve) => (taken = resolve));
    // The first request, as far as anyone else can tell: a transaction that holds the key and is not done.
    const first = app.get(PrismaService).$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO idempotency_keys (business_id, key, body_hash) VALUES (${businessId}::uuid, ${key}, 'x')`;
      taken();
      await released;
    });
    await hasKey;

    const second = await book(body(0), key).expect(409);
    release();
    await first;

    expect(second.body).toMatchObject({ statusCode: 409, code: 'inProgress' });
    expect(second.headers['retry-after']).toBe('3');
    expect(await count()).toBe(0);
  }, 20_000);

  it('still books without a key, as before', async () => {
    const { book, body, count } = await setUp();

    await book(body(0)).expect(201);
    await book(body(1, 'Boris')).expect(409);

    expect(await count()).toBe(1);
  });
});
