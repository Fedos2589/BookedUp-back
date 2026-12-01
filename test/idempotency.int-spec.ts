import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';

import type { Prisma } from '../src/generated/prisma/client.js';
import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;
let prisma: PrismaService;
let idempotency: IdempotencyService;

beforeAll(async () => {
  app = await createTestApp();
  prisma = app.get(PrismaService);
  idempotency = app.get(IdempotencyService);
});
afterAll(async () => {
  await app.close();
});

const newBusiness = async () => (await signUpOwner(app)).business.id as string;
const newKey = () => randomUUID();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// One call of the service the way a controller makes it: inside a transaction of its own.
const call = <T extends Prisma.InputJsonValue>(
  businessId: string,
  key: string,
  body: unknown,
  fn: () => Promise<T>,
  waitMs?: number,
) => prisma.$transaction((tx) => idempotency.run(tx, businessId, key, body, fn, waitMs));

describe('IdempotencyService', () => {
  it('runs the work once and answers a repeat with the stored response', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const work = vi.fn(async () => ({ id: 'first' }));

    const first = await call(businessId, key, { a: 1 }, work);
    const second = await call(businessId, key, { a: 1 }, work);

    expect(first).toEqual({ id: 'first' });
    expect(second).toEqual({ id: 'first' });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('takes the same body with its keys in another order for a repeat', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const work = vi.fn(async () => 'done');

    await call(businessId, key, { a: 1, b: { c: 2, d: 3 } }, work);
    await call(businessId, key, { b: { d: 3, c: 2 }, a: 1 }, work);

    expect(work).toHaveBeenCalledTimes(1);
  });

  it('answers 422 to the same key with another body and does not run the work', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const work = vi.fn(async () => 'done');
    await call(businessId, key, { a: 1 }, work);

    await expect(call(businessId, key, { a: 2 }, work)).rejects.toMatchObject({
      status: 422,
      response: { statusCode: 422, code: 'idempotencyKeyReused' },
    });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('keeps a key to its business', async () => {
    const [one, other] = [await newBusiness(), await newBusiness()];
    const key = newKey();

    expect(await call(one, key, {}, async () => 'one')).toBe('one');
    expect(await call(other, key, {}, async () => 'other')).toBe('other');
  });

  it('makes two concurrent calls with one key do the work once and give both the same response', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const work = vi.fn(async () => {
      await wait(300);
      return { id: randomUUID() };
    });

    const [a, b] = await Promise.all([call(businessId, key, { a: 1 }, work), call(businessId, key, { a: 1 }, work)]);

    expect(work).toHaveBeenCalledTimes(1);
    expect(b).toEqual(a);
    expect(await prisma.idempotencyKey.count({ where: { businessId, key } })).toBe(1);
  });

  it('lets the waiting call do the work itself when the first one rolls back', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const failing = async () => {
      await wait(300);
      throw new Error('slot taken');
    };

    const first = call(businessId, key, {}, failing).catch((error: unknown) => error);
    await wait(100);
    const second = await call(businessId, key, {}, async () => 'second');

    expect(await first).toBeInstanceOf(Error);
    expect(second).toBe('second');
    expect(await prisma.idempotencyKey.count({ where: { businessId, key } })).toBe(1);
  });

  it('answers 409 inProgress when the first call is still running after the wait', async () => {
    const businessId = await newBusiness();
    const key = newKey();
    const slow = async () => {
      await wait(1000);
      return 'slow';
    };

    const first = call(businessId, key, {}, slow);
    await wait(100);
    const second = await call(businessId, key, {}, async () => 'second', 200).catch((error: unknown) => error);

    expect(second).toMatchObject({ status: 409, response: { statusCode: 409, code: 'inProgress' } });
    expect(await first).toBe('slow');
  });

  it('gives the lock wait the transaction had back after the key is taken', async () => {
    const businessId = await newBusiness();

    const after = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('lock_timeout', '7s', true)`;
      await idempotency.run(tx, businessId, newKey(), {}, async () => 1);
      return (await tx.$queryRaw<[{ lock_timeout: string }]>`SELECT current_setting('lock_timeout') AS lock_timeout`)[0]
        .lock_timeout;
    });

    expect(after).toBe('7s');
  });

  it('forgets keys older than a day and keeps the newer ones', async () => {
    const businessId = await newBusiness();
    const [old, recent] = [newKey(), newKey()];
    await call(businessId, old, {}, async () => 1);
    await call(businessId, recent, {}, async () => 2);
    await prisma.idempotencyKey.updateMany({
      where: { businessId, key: old },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });

    await idempotency.purgeExpired(new Date());

    const kept = await prisma.idempotencyKey.findMany({ where: { businessId }, select: { key: true } });
    expect(kept).toEqual([{ key: recent }]);
  });
});
