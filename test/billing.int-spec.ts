import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PAYMENT_PROVIDER, PaymentDeclinedError, type PaymentProvider } from '../src/billing/payment-provider.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  DAY,
  endTrial,
  memberOf,
  PADDLE_TEST_ENV,
  setPaddleEnv,
  signUpOwner,
  subscribe,
  unsetPaddleEnv,
} from './helpers.js';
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
const billingOf = (businessId: string, cookie: string) =>
  http().get(`/businesses/${businessId}/billing`).set('Cookie', cookie);

describe('GET /businesses/:businessId/billing', () => {
  it('gives a new business a 14-day trial with everything on sale', async () => {
    const { cookie, business } = await signUpOwner(app);
    const staff = (name: string) =>
      http().post(`/businesses/${business.id}/staff`).set('Cookie', cookie).send({ name }).expect(201);
    await staff('Hana');
    const archived = await staff('Ira');
    await prisma.staff.update({ where: { id: archived.body.id as string }, data: { archivedAt: new Date() } });

    const res = await billingOf(business.id, cookie).expect(200);

    const { createdAt } = await prisma.business.findUniqueOrThrow({ where: { id: business.id } });
    expect(Date.parse(res.body.trialEndsAt as string) - createdAt.getTime()).toBeGreaterThan(14 * DAY - 60_000);
    expect(Date.parse(res.body.trialEndsAt as string) - createdAt.getTime()).toBeLessThan(14 * DAY + 60_000);
    expect(res.body).toMatchObject({
      state: 'trial',
      staffLimit: null,
      staffCount: 1,
      subscription: null,
      paddle: { environment: 'sandbox', clientToken: 'test_client_token' },
    });
    expect(res.body.plans).toHaveLength(6);
    expect(res.body.plans).toContainEqual({
      plan: 'PRO',
      interval: 'MONTH',
      priceId: PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH,
      staffLimit: 5,
    });
  });

  it('is exempt for a business marked so', async () => {
    const { cookie, business } = await signUpOwner(app);
    await prisma.business.update({ where: { id: business.id }, data: { billingExempt: true } });
    await endTrial(prisma, business.id);

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({ state: 'exempt' });
  });

  it('is expired once the trial is over and nothing was bought, a canceled subscription included', async () => {
    const { cookie, business } = await signUpOwner(app);
    await endTrial(prisma, business.id);
    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({ state: 'expired' });

    await subscribe(prisma, business.id, 'PRO', 'CANCELED');

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      state: 'expired',
      subscription: null,
    });
  });

  it("is active on a live subscription, with the plan's limit", async () => {
    const { cookie, business } = await signUpOwner(app);
    await subscribe(prisma, business.id, 'PRO', 'ACTIVE');

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      state: 'active',
      staffLimit: 5,
      subscription: { plan: 'PRO', interval: 'MONTH', status: 'ACTIVE', currentPeriodEndsAt: null, cancelAt: null },
    });
  });

  it('shows the subscription that goes on, not the cancelling one Paddle wrote about last', async () => {
    const { cookie, business } = await signUpOwner(app);
    const extra = await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    await subscribe(prisma, business.id, 'ADVANCED', 'ACTIVE');
    await prisma.subscription.update({
      where: { id: extra.id, businessId: business.id },
      data: { cancelAt: new Date(Date.now() + DAY), eventAt: new Date(Date.now() + 1000) },
    });

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      staffLimit: null,
      subscription: { plan: 'ADVANCED', cancelAt: null },
    });
  });

  it.each([
    ['PAST_DUE', 'pastDue'],
    ['TRIALING', 'active'],
  ] as const)('counts a %s subscription as live: %s, and no second checkout', async (status, state) => {
    const { cookie, business } = await signUpOwner(app);
    await endTrial(prisma, business.id);
    await subscribe(prisma, business.id, 'PRO', status);

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      state,
      staffLimit: 5,
      subscription: { status },
    });
    await http()
      .post(`/businesses/${business.id}/billing/checkout`)
      .set('Cookie', cookie)
      .send({ plan: 'PRO', interval: 'MONTH' })
      .expect(409);
  });

  it('counts a PAUSED subscription as none', async () => {
    const { cookie, business } = await signUpOwner(app);
    await endTrial(prisma, business.id);
    await subscribe(prisma, business.id, 'PRO', 'PAUSED');

    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      state: 'expired',
      subscription: null,
    });
  });

  it('is readable by a master and closed to a stranger', async () => {
    const { business } = await signUpOwner(app);
    const master = await memberOf(app, business.id, 'MASTER');
    const stranger = await signUpOwner(app);

    await billingOf(business.id, master.cookie).expect(200);
    await billingOf(business.id, stranger.cookie).expect(403);
  });
});

describe('POST /businesses/:businessId/billing/checkout', () => {
  const spyOnCheckout = () =>
    vi
      .spyOn(app.get<PaymentProvider>(PAYMENT_PROVIDER), 'createCheckout')
      .mockResolvedValue({ transactionId: 'txn_test' });
  const checkout = (businessId: string, cookie: string, body: object = { plan: 'PRO', interval: 'MONTH' }) =>
    http().post(`/businesses/${businessId}/billing/checkout`).set('Cookie', cookie).send(body);

  afterEach(() => void vi.restoreAllMocks());

  it('gives the owner a Paddle transaction for this business and the chosen price', async () => {
    const { cookie, business } = await signUpOwner(app);
    const createCheckout = spyOnCheckout();

    await checkout(business.id, cookie).expect(201).expect({ transactionId: 'txn_test' });

    expect(createCheckout.mock.calls).toEqual([
      [{ businessId: business.id, priceId: PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH }],
    ]);
  });

  it('is for the owner only', async () => {
    const { business } = await signUpOwner(app);
    const admin = await memberOf(app, business.id, 'ADMIN');
    const createCheckout = spyOnCheckout();

    await checkout(business.id, admin.cookie).expect(403);

    expect(createCheckout).not.toHaveBeenCalled();
  });

  it('refuses a second subscription', async () => {
    const { cookie, business } = await signUpOwner(app);
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    const createCheckout = spyOnCheckout();

    const res = await checkout(business.id, cookie).expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'plan', message: 'Already subscribed' });
    expect(createCheckout).not.toHaveBeenCalled();
  });

  it('answers 502 when Paddle fails', async () => {
    const { cookie, business } = await signUpOwner(app);
    spyOnCheckout().mockRejectedValue(new Error('Paddle is down'));

    const res = await checkout(business.id, cookie).expect(502);

    expect(res.body).toMatchObject({ code: 'badGateway', message: 'Payment service unavailable' });
  });

  it('refuses a plan that is not on sale', async () => {
    const { cookie, business } = await signUpOwner(app);

    await checkout(business.id, cookie, { plan: 'GOLD', interval: 'MONTH' }).expect(400);
  });
});

describe('GET /public/paddle', () => {
  it('hands anyone what Paddle.js needs', async () => {
    await http().get('/public/paddle').expect(200).expect({ environment: 'sandbox', clientToken: 'test_client_token' });
  });
});

describe('PUT /businesses/:businessId/billing/plan', () => {
  const spyOnChange = () =>
    vi.spyOn(app.get<PaymentProvider>(PAYMENT_PROVIDER), 'changePlan').mockResolvedValue(undefined);
  const change = (businessId: string, cookie: string, body: object = { plan: 'PRO', interval: 'MONTH' }) =>
    http().put(`/businesses/${businessId}/billing/plan`).set('Cookie', cookie).send(body);

  afterEach(() => void vi.restoreAllMocks());

  it('asks Paddle to move the subscription to the chosen price, leaving the row to the webhook', async () => {
    const { cookie, business } = await signUpOwner(app);
    const row = await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    const changePlan = spyOnChange();

    await change(business.id, cookie).expect(204);

    expect(changePlan.mock.calls).toEqual([[row.paddleSubscriptionId, PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH]]);
    expect((await billingOf(business.id, cookie).expect(200)).body).toMatchObject({
      subscription: { plan: 'STARTER' },
    });
  });

  // The row changes with the webhook: until then it cannot say what Paddle has.
  it('passes a change back to the old plan on before the webhook of the first one', async () => {
    const { cookie, business } = await signUpOwner(app);
    const row = await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    const changePlan = spyOnChange();

    await change(business.id, cookie).expect(204);
    await change(business.id, cookie, { plan: 'STARTER', interval: 'MONTH' }).expect(204);

    expect(changePlan.mock.calls).toEqual([
      [row.paddleSubscriptionId, PADDLE_TEST_ENV.PADDLE_PRICE_PRO_MONTH],
      [row.paddleSubscriptionId, PADDLE_TEST_ENV.PADDLE_PRICE_STARTER_MONTH],
    ]);
  });

  it('is for the owner only', async () => {
    const { business } = await signUpOwner(app);
    const admin = await memberOf(app, business.id, 'ADMIN');
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    const changePlan = spyOnChange();

    await change(business.id, admin.cookie).expect(403);

    expect(changePlan).not.toHaveBeenCalled();
  });

  const resume = 'Resume the subscription or fix the payment in the portal';
  it.each([
    ['nothing bought', null, {}, 'No live subscription'],
    ['a canceled subscription', 'CANCELED', {}, 'No live subscription'],
    ['a scheduled cancel', 'ACTIVE', { cancelAt: new Date(Date.now() + DAY) }, resume],
    ['a failed payment', 'PAST_DUE', {}, resume],
    ["Paddle's trial", 'TRIALING', {}, 'The plan can be changed once the trial ends'],
  ] as const)('refuses on %s', async (_, status, data, message) => {
    const { cookie, business } = await signUpOwner(app);
    if (status) {
      const row = await subscribe(prisma, business.id, 'STARTER', status);
      await prisma.subscription.update({ where: { id: row.id, businessId: business.id }, data });
    }
    const changePlan = spyOnChange();

    const res = await change(business.id, cookie).expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'plan', message });
    expect(changePlan).not.toHaveBeenCalled();
  });

  it('answers 502 when Paddle fails', async () => {
    const { cookie, business } = await signUpOwner(app);
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    spyOnChange().mockRejectedValue(new Error('Paddle is down'));

    await change(business.id, cookie).expect(502);
  });

  it('sends the owner to the portal when the card is declined', async () => {
    const { cookie, business } = await signUpOwner(app);
    await subscribe(prisma, business.id, 'STARTER', 'ACTIVE');
    spyOnChange().mockRejectedValue(new PaymentDeclinedError());

    const res = await change(business.id, cookie).expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'plan', message: 'Fix the payment in the portal' });
  });

  it('refuses a plan that is not on sale', async () => {
    const { cookie, business } = await signUpOwner(app);

    await change(business.id, cookie, { plan: 'GOLD', interval: 'MONTH' }).expect(400);
  });
});

describe('POST /businesses/:businessId/billing/portal', () => {
  const spyOnPortal = () =>
    vi.spyOn(app.get<PaymentProvider>(PAYMENT_PROVIDER), 'portalUrl').mockResolvedValue('https://portal.test/x');
  const portal = (businessId: string, cookie: string) =>
    http().post(`/businesses/${businessId}/billing/portal`).set('Cookie', cookie);

  afterEach(() => void vi.restoreAllMocks());

  it('opens the portal of the subscription, a canceled one included', async () => {
    const { cookie, business } = await signUpOwner(app);
    const row = await subscribe(prisma, business.id, 'PRO', 'CANCELED');
    const portalUrl = spyOnPortal();

    await portal(business.id, cookie).expect(201).expect({ url: 'https://portal.test/x' });

    expect(portalUrl.mock.calls).toEqual([['ctm_test', row.paddleSubscriptionId]]);
  });

  it('prefers the live subscription to one canceled later', async () => {
    const { cookie, business } = await signUpOwner(app);
    const live = await subscribe(prisma, business.id, 'PRO', 'ACTIVE');
    await subscribe(prisma, business.id, 'STARTER', 'CANCELED');
    const portalUrl = spyOnPortal();

    await portal(business.id, cookie).expect(201);

    expect(portalUrl.mock.calls).toEqual([['ctm_test', live.paddleSubscriptionId]]);
  });

  it('has nothing to open before anything was bought', async () => {
    const { cookie, business } = await signUpOwner(app);
    const portalUrl = spyOnPortal();

    const res = await portal(business.id, cookie).expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'plan', message: 'No subscription' });
    expect(portalUrl).not.toHaveBeenCalled();
  });

  it('is for the owner only', async () => {
    const { business } = await signUpOwner(app);
    const admin = await memberOf(app, business.id, 'ADMIN');
    await subscribe(prisma, business.id, 'PRO', 'ACTIVE');

    await portal(business.id, admin.cookie).expect(403);
  });
});
