import { type INestApplication, Logger } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { PADDLE_TEST_ENV, setPaddleEnv, signUpOwner, unsetPaddleEnv } from './helpers.js';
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

const sign = (body: string, secret: string = PADDLE_TEST_ENV.PADDLE_WEBHOOK_SECRET) => {
  const ts = Math.floor(Date.now() / 1000);
  return `ts=${ts};h1=${createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')}`;
};

// What createCheckout puts next to the business id: proof that the checkout was ours.
const checkoutSig = (businessId: string) =>
  createHmac('sha256', PADDLE_TEST_ENV.PADDLE_WEBHOOK_SECRET).update(`checkout:${businessId}`).digest('hex');

const deliver = (payload: object, signature?: string | null) => {
  const body = JSON.stringify(payload);
  const req = request(app.getHttpServer()).post('/paddle/webhook').set('Content-Type', 'application/json');
  return (signature === null ? req : req.set('Paddle-Signature', signature ?? sign(body))).send(body);
};

interface EventOptions {
  type?: string;
  occurredAt?: string;
  subscriptionId: string;
  businessId?: string;
  sig?: string;
  status?: string;
  priceId?: string;
  cancelAt?: string;
}

// The shape of Paddle's subscription.created / subscription.updated, the fields we read.
const event = ({
  type = 'subscription.created',
  occurredAt = '2026-12-22T10:00:00.000000Z',
  subscriptionId,
  businessId,
  sig = businessId && checkoutSig(businessId),
  status = 'active',
  priceId = PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH,
  cancelAt,
}: EventOptions) => ({
  event_type: type,
  occurred_at: occurredAt,
  data: {
    id: subscriptionId,
    customer_id: 'ctm_test',
    status,
    custom_data: businessId ? { businessId, sig } : null,
    items: [{ price: { id: priceId } }],
    current_billing_period: { ends_at: '2027-01-22T10:00:00Z' },
    scheduled_change: cancelAt ? { action: 'cancel', effective_at: cancelAt } : null,
  },
});

const subscriptionId = () => `sub_${randomUUID()}`;
const newBusinessId = async () => (await signUpOwner(app)).business.id;
const rows = (paddleSubscriptionId: string) => prisma.subscription.findMany({ where: { paddleSubscriptionId } });

describe('the Paddle webhook', () => {
  it('saves a new subscription with its plan, interval and status', async () => {
    const id = subscriptionId();
    const businessId = await newBusinessId();

    await deliver(event({ subscriptionId: id, businessId })).expect(200);

    expect(await rows(id)).toMatchObject([
      {
        businessId,
        paddleCustomerId: 'ctm_test',
        status: 'ACTIVE',
        plan: 'PRO',
        interval: 'MONTH',
        currentPeriodEndsAt: new Date('2027-01-22T10:00:00Z'),
        cancelAt: null,
      },
    ]);
  });

  it('changes nothing when the same event comes twice', async () => {
    const id = subscriptionId();
    const payload = event({ subscriptionId: id, businessId: await newBusinessId() });
    await deliver(payload).expect(200);
    const first = await rows(id);

    await deliver(payload).expect(200);

    expect(await rows(id)).toEqual(first);
  });

  it('applies a newer event and ignores an older one that arrives later, to the microsecond', async () => {
    const id = subscriptionId();
    const businessId = await newBusinessId();
    const update = (occurredAt: string, priceId: string) =>
      deliver(event({ type: 'subscription.updated', subscriptionId: id, businessId, occurredAt, priceId })).expect(200);

    await update('2026-12-22T10:00:00.000002Z', PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH);
    await update('2026-12-22T10:00:00.000003Z', PADDLE_TEST_ENV.PADDLE_PRICE_ADVANCED_YEAR);
    await update('2026-12-22T10:00:00.000001Z', PADDLE_TEST_ENV.PADDLE_PRICE_STARTER_MONTH);

    expect(await rows(id)).toMatchObject([{ plan: 'ADVANCED', interval: 'YEAR' }]);
  });

  it('records a cancellation', async () => {
    const id = subscriptionId();
    const businessId = await newBusinessId();
    await deliver(event({ subscriptionId: id, businessId, cancelAt: '2027-01-22T10:00:00Z' })).expect(200);
    expect(await rows(id)).toMatchObject([{ cancelAt: new Date('2027-01-22T10:00:00Z') }]);

    await deliver(
      event({
        type: 'subscription.canceled',
        subscriptionId: id,
        businessId,
        status: 'canceled',
        occurredAt: '2027-01-22T10:00:00Z',
      }),
    ).expect(200);

    expect(await rows(id)).toMatchObject([{ status: 'CANCELED', cancelAt: null }]);
  });

  it('keeps the plan and records a cancellation that names a price unknown to us', async () => {
    const id = subscriptionId();
    const businessId = await newBusinessId();
    await deliver(event({ subscriptionId: id, businessId })).expect(200);

    await deliver(
      event({
        type: 'subscription.canceled',
        subscriptionId: id,
        businessId,
        status: 'canceled',
        priceId: `pri_${'z'.repeat(26)}`,
        occurredAt: '2026-12-23T10:00:00Z',
      }),
    ).expect(200);

    expect(await rows(id)).toMatchObject([{ status: 'CANCELED', plan: 'PRO', interval: 'MONTH' }]);
  });

  it.each([
    ['no business', undefined],
    ['a business that does not exist', randomUUID()],
  ])('records a cancellation of a saved subscription whose custom_data names %s', async (_, named) => {
    const id = subscriptionId();
    await deliver(event({ subscriptionId: id, businessId: await newBusinessId() })).expect(200);

    await deliver(
      event({
        type: 'subscription.canceled',
        subscriptionId: id,
        businessId: named,
        status: 'canceled',
        occurredAt: '2026-12-23T10:00:00Z',
      }),
    ).expect(200);

    expect(await rows(id)).toMatchObject([{ status: 'CANCELED' }]);
  });

  // The client token is public: anyone can open a checkout that names any business.
  it('saves nothing for a new subscription whose business we did not sign', async () => {
    const [unsigned, forged] = [subscriptionId(), subscriptionId()];
    const businessId = await newBusinessId();
    const sigOfAnother = checkoutSig(await newBusinessId());

    await deliver(event({ subscriptionId: unsigned, businessId, sig: '' })).expect(200);
    await deliver(event({ subscriptionId: forged, businessId, sig: sigOfAnother })).expect(200);

    expect(await prisma.subscription.count({ where: { businessId } })).toBe(0);
  });

  it('saves nothing for an unknown price on a new subscription, and logs an error: it was paid for', async () => {
    const id = subscriptionId();
    const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);

    await deliver(
      event({ subscriptionId: id, businessId: await newBusinessId(), priceId: `pri_${'z'.repeat(26)}` }),
    ).expect(200);

    expect(await rows(id)).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(id));
    error.mockRestore();
  });

  it('saves nothing without a business, or with one that does not exist', async () => {
    const [unnamed, foreign] = [subscriptionId(), subscriptionId()];

    await deliver(event({ subscriptionId: unnamed })).expect(200);
    await deliver(event({ subscriptionId: foreign, businessId: randomUUID() })).expect(200);

    expect(await rows(unnamed)).toEqual([]);
    expect(await rows(foreign)).toEqual([]);
  });

  it('never moves a saved subscription to another business named in custom_data', async () => {
    const id = subscriptionId();
    const businessId = await newBusinessId();
    await deliver(event({ subscriptionId: id, businessId })).expect(200);

    await deliver(
      event({
        type: 'subscription.updated',
        subscriptionId: id,
        businessId: await newBusinessId(),
        status: 'past_due',
        occurredAt: '2026-12-23T10:00:00Z',
      }),
    ).expect(200);

    expect(await rows(id)).toMatchObject([{ businessId, status: 'PAST_DUE' }]);
  });

  it('refuses a bad or missing signature', async () => {
    const id = subscriptionId();
    const payload = event({ subscriptionId: id, businessId: await newBusinessId() });

    await deliver(payload, sign(JSON.stringify(payload), 'another-secret')).expect(401);
    await deliver(payload, 'nonsense').expect(401);
    await deliver(payload, null).expect(401);

    expect(await rows(id)).toEqual([]);
  });

  it('answers 200 to an event that is not about a subscription', async () => {
    await deliver({ event_type: 'transaction.completed', occurred_at: '2026-12-22T10:00:00Z', data: {} }).expect(200);
  });
});
