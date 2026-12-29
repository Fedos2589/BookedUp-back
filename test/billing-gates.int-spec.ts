import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { bookAsClient, endTrial, nextMonday, setPaddleEnv, signUpOwner, subscribe, unsetPaddleEnv } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;
let prisma: PrismaService;

beforeAll(async () => {
  setPaddleEnv();
  app = await createTestApp();
  prisma = app.get(PrismaService);
});

afterAll(async () => {
  await app.close();
  unsetPaddleEnv();
});

const http = () => request(app.getHttpServer());

// A Monday far ahead. The business is in Moscow (UTC+3): the window 10:00–13:00 is three slots from 07:00Z.
const slot = (index: number) => ({
  startsAt: `2030-01-07T${String(7 + index).padStart(2, '0')}:00:00.000Z`,
  endsAt: `2030-01-07T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
});

const phone = () => `+7${randomUUID().replace(/\D/g, '').padEnd(10, '0').slice(0, 10)}`;

// An owner whose master Anna works on Mondays in hourly slots.
const setUp = async () => {
  const { cookie, business } = await signUpOwner(app);
  const url = `/businesses/${business.id}`;
  const staffId = (await http().post(`${url}/staff`).set('Cookie', cookie).send({ name: 'Anna' }).expect(201)).body
    .id as string;
  await http()
    .put(`${url}/staff/${staffId}/weekly-windows`)
    .set('Cookie', cookie)
    .send({ windows: [{ weekday: 1, startMinute: 600, durationMinutes: 180, slotMinutes: 60, title: null }] })
    .expect(200);
  const post = (path: string, body: object, key?: string) => {
    const req = http().post(`${url}/appointments${path}`).set('Cookie', cookie);
    return (key ? req.set('Idempotency-Key', key) : req).send(body);
  };
  const booking = (index: number) => ({ staffId, ...slot(index), newClient: { name: 'Olga', phone: phone() } });
  return { cookie, business, staffId, url, post, booking };
};

const subscriptionRequired = { statusCode: 402, error: 'Payment Required', code: 'subscriptionRequired' };

describe('a business without a subscription, in the cabinet', () => {
  it.each(['', '/walk-ins'])('takes no new booking (POST appointments%s)', async (path) => {
    const { business, post, booking } = await setUp();
    await endTrial(prisma, business.id);

    // A walk-in is a seat: the gate answers before the meeting is looked for.
    const seat = path ? { oneOffSessionId: randomUUID() } : {};

    const res = await post(path, { ...booking(0), ...seat }).expect(402);

    expect(res.body).toMatchObject(subscriptionRequired);
    expect(await prisma.appointment.count({ where: { businessId: business.id } })).toBe(0);
  });

  it('still moves and cancels what was booked', async () => {
    const { cookie, business, url, staffId, post, booking } = await setUp();
    const { body } = await post('', booking(0)).expect(201);
    await endTrial(prisma, business.id);

    await http()
      .patch(`${url}/appointments/${body.id as string}`)
      .set('Cookie', cookie)
      .send({ staffId, ...slot(1) })
      .expect(200);
    await http()
      .patch(`${url}/appointments/${body.id as string}/status`)
      .set('Cookie', cookie)
      .send({ status: 'CANCELLED' })
      .expect(200);
  });

  it('answers a repeat of a booking made before the trial ended with that booking', async () => {
    const { business, post, booking } = await setUp();
    const input = booking(0);
    const key = randomUUID();
    const first = await post('', input, key).expect(201);
    await endTrial(prisma, business.id);

    const repeat = await post('', input, key).expect(201);

    expect(repeat.body).toEqual(first.body);
  });

  it('books again once a plan is bought', async () => {
    const { business, post, booking } = await setUp();
    await endTrial(prisma, business.id);
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');

    await post('', booking(0)).expect(201);
  });
});

describe('a business without a subscription, on its public page', () => {
  const page = (slug: string) => http().get(`/public/businesses/${slug}`).expect(200);
  // The visitor's window is a month ahead: the first Monday at least a week from now.
  const soon = () => ({
    startsAt: `${nextMonday()}T07:00:00.000Z`,
    endsAt: `${nextMonday()}T08:00:00.000Z`,
    name: 'Olga',
  });

  it('says so, and takes no booking, whether a master is named or not', async () => {
    const { business, staffId } = await setUp();
    await endTrial(prisma, business.id);

    expect((await page(business.slug)).body).toMatchObject({ bookingOpen: false });
    for (const who of [{}, { staffId }]) {
      const res = await bookAsClient(app, business.slug, { ...soon(), ...who }).expect(402);
      expect(res.body).toMatchObject(subscriptionRequired);
    }
    expect(await prisma.appointment.count({ where: { businessId: business.id } })).toBe(0);
  });

  it('answers 402 before looking for a free master', async () => {
    const { business } = await setUp();
    await endTrial(prisma, business.id);

    // Nobody works at this hour: a search would answer 409.
    const night = { startsAt: `${nextMonday()}T01:00:00.000Z`, endsAt: `${nextMonday()}T02:00:00.000Z` };

    await bookAsClient(app, business.slug, { ...soon(), ...night }).expect(402);
  });

  it('answers a repeat of a booking made before the trial ended with that booking', async () => {
    const { business } = await setUp();
    const body = { ...soon(), phone: phone() };
    const headers = { 'Idempotency-Key': randomUUID() };
    const first = await bookAsClient(app, business.slug, body, headers).expect(201);
    await endTrial(prisma, business.id);

    const repeat = await bookAsClient(app, business.slug, body, headers).expect(201);

    expect(repeat.body.booking).toEqual(first.body.booking);
  });

  it('is open during the trial and on a plan', async () => {
    const { business } = await setUp();
    expect((await page(business.slug)).body).toMatchObject({ bookingOpen: true });

    await endTrial(prisma, business.id);
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');

    expect((await page(business.slug)).body).toMatchObject({ bookingOpen: true });
    await bookAsClient(app, business.slug, soon()).expect(201);
  });
});

describe('masters on a plan', () => {
  const staffLimit = { statusCode: 402, error: 'Payment Required', code: 'staffLimit' };

  // An owner past the trial, with Anna and as many more masters as asked, added while it ran.
  const onPlan = async (plan: 'STARTER' | 'PRO' | 'ADVANCED', extra = 0) => {
    const { cookie, business, url, staffId } = await setUp();
    const add = (name = 'Bella') => http().post(`${url}/staff`).set('Cookie', cookie).send({ name });
    const change = (id: string, body: object) => http().patch(`${url}/staff/${id}`).set('Cookie', cookie).send(body);
    for (let i = 0; i < extra; i++) await add().expect(201);
    await endTrial(prisma, business.id);
    await subscribe(prisma, business.id, plan, 'ACTIVE');
    const active = () => prisma.staff.count({ where: { businessId: business.id, archivedAt: null } });
    return { business, staffId, add, change, active };
  };

  it('takes no more than the plan has room for, but still renames', async () => {
    const { staffId, add, change, active } = await onPlan('STARTER', 1);

    expect((await add().expect(402)).body).toMatchObject(staffLimit);
    await change(staffId, { name: 'Ann', archived: false }).expect(200);
    expect(await active()).toBe(2);
  });

  it('refuses to bring an archived master back over the limit', async () => {
    const { staffId, add, change, active } = await onPlan('STARTER', 1);
    await change(staffId, { archived: true }).expect(200);
    await add().expect(201);

    expect((await change(staffId, { archived: false }).expect(402)).body).toMatchObject(staffLimit);
    expect(await active()).toBe(2);
  });

  it('keeps everyone after a downgrade and refuses only one more', async () => {
    const { add, active } = await onPlan('STARTER', 2);

    await add().expect(402);
    expect(await active()).toBe(3);
  });

  it('lets only one of two simultaneous adds take the last place', async () => {
    const { business, staffId, add, change, active } = await onPlan('STARTER', 1);
    await change(staffId, { archived: true }).expect(200);

    // Hold the business row until both adds are stuck on it, so they really overlap.
    const adds = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${business.id}::uuid FOR UPDATE`;
      const sent = Promise.all([add(), add()]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { sent }; // wrapped: returning the promise itself would await it under the lock
    });
    const statuses = (await adds.sent).map((res) => res.status);

    expect(statuses.sort((a, b) => a - b)).toEqual([201, 402]);
    expect(await active()).toBe(2);
  });

  it('has no limit on Advanced', async () => {
    const { add } = await onPlan('ADVANCED', 8);

    await add().expect(201);
  });

  it('has no limit during the trial', async () => {
    const { cookie, url } = await setUp();

    await http().post(`${url}/staff`).set('Cookie', cookie).send({ name: 'Bella' }).expect(201);
  });
});
