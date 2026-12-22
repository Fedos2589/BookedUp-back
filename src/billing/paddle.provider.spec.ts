import { createHmac, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { PaddleProvider } from './paddle.provider.js';
import { InvalidWebhookSignatureError, PaymentDeclinedError } from './payment-provider.js';

const secret = 'pdl_ntfset_secret';
const provider = new PaddleProvider(
  new ConfigService({
    PADDLE_ENVIRONMENT: 'sandbox',
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_WEBHOOK_SECRET: secret,
  }) as ConfigService<Env, true>,
);

const sign = (body: string) => {
  const ts = Math.floor(Date.now() / 1000);
  return `ts=${ts};h1=${createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')}`;
};

const businessId = randomUUID();

const body = (eventType: string, data: object = {}) =>
  JSON.stringify({
    event_id: 'evt_1',
    notification_id: 'ntf_1',
    event_type: eventType,
    occurred_at: '2030-01-15T12:00:00.123456Z',
    data: {
      id: 'sub_1',
      status: 'past_due',
      customer_id: 'ctm_1',
      custom_data: { businessId },
      items: [{ quantity: 1, price: { id: 'pri_1', unit_price: { amount: '1000', currency_code: 'USD' } } }],
      current_billing_period: { starts_at: '2030-01-01T00:00:00Z', ends_at: '2030-02-01T00:00:00Z' },
      billing_cycle: { interval: 'month', frequency: 1 },
      scheduled_change: { action: 'cancel', effective_at: '2030-02-01T00:00:00Z' },
      ...data,
    },
  });

const parse = (raw: string) => provider.parseWebhook(raw, sign(raw));

describe('PaddleProvider.parseWebhook', () => {
  it('reads a subscription event, keeping the microseconds of occurred_at', async () => {
    await expect(parse(body('subscription.updated'))).resolves.toEqual({
      occurredAt: '2030-01-15T12:00:00.123456Z',
      subscriptionId: 'sub_1',
      customerId: 'ctm_1',
      businessId,
      status: 'PAST_DUE',
      priceId: 'pri_1',
      currentPeriodEndsAt: new Date('2030-02-01T00:00:00Z'),
      cancelAt: new Date('2030-02-01T00:00:00Z'),
    });
  });

  it('has no cancel date for another scheduled change, nor a period once there is none', async () => {
    const raw = body('subscription.paused', {
      status: 'paused',
      current_billing_period: null,
      scheduled_change: { action: 'resume', effective_at: '2030-02-01T00:00:00Z' },
    });

    await expect(parse(raw)).resolves.toMatchObject({ status: 'PAUSED', currentPeriodEndsAt: null, cancelAt: null });
  });

  it.each([null, {}, { businessId: 'not-a-uuid' }, { businessId: 7 }])(
    'has no business for custom_data %j',
    async (customData) => {
      await expect(parse(body('subscription.created', { custom_data: customData }))).resolves.toMatchObject({
        businessId: null,
      });
    },
  );

  it('is null for an event that is not about a subscription', async () => {
    const raw = JSON.stringify({
      event_id: 'evt_2',
      event_type: 'customer.created',
      occurred_at: '2030-01-15T12:00:00Z',
      data: { id: 'ctm_1', email: 'a@example.com' },
    });

    await expect(parse(raw)).resolves.toBeNull();
  });

  it('throws InvalidWebhookSignatureError on a bad signature or a header that is not one', async () => {
    const raw = body('subscription.updated');

    await expect(provider.parseWebhook(`${raw} `, sign(raw))).rejects.toThrow(InvalidWebhookSignatureError);
    await expect(provider.parseWebhook(raw, 'nonsense')).rejects.toThrow(InvalidWebhookSignatureError);
    await expect(provider.parseWebhook(raw, '')).rejects.toThrow(InvalidWebhookSignatureError);
  });

  // Signed by Paddle, so not a matter of the signature: skipped, or Paddle would repeat it for nothing.
  it.each([{ items: undefined }, { status: 'something_new' }, { customer_id: undefined }])(
    'is null for a subscription event it cannot read: %j',
    async (data) => {
      await expect(parse(body('subscription.updated', data))).resolves.toBeNull();
    },
  );
});

describe('PaddleProvider requests', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const answer = (data: object) => fetchMock.mockResolvedValue(new Response(JSON.stringify({ data, meta: {} })));
  const sent = (call = 0) => {
    const [url, init] = fetchMock.mock.calls[call]!;
    const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
    return { url, method: init?.method, body };
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('creates a transaction that carries the business', async () => {
    answer({ id: 'txn_1', items: [], payments: [] });

    await expect(provider.createCheckout({ businessId, priceId: 'pri_1' })).resolves.toEqual({
      transactionId: 'txn_1',
    });
    expect(sent()).toEqual({
      url: 'https://sandbox-api.paddle.com/transactions?', // the SDK's, for its empty query
      method: 'POST',
      body: { items: [{ price_id: 'pri_1', quantity: 1 }], custom_data: { businessId } },
    });
  });

  const subscriptionOn = (priceId: string) =>
    new Response(
      JSON.stringify({
        data: {
          id: 'sub_1',
          items: [
            {
              quantity: 1,
              product: { id: 'pro_1' },
              price: {
                id: priceId,
                unit_price: { amount: '1000', currency_code: 'USD' },
                quantity: { minimum: 1, maximum: 1 },
              },
            },
          ],
          billing_cycle: { interval: 'month', frequency: 1 },
        },
        meta: {},
      }),
    );

  it('changes the price of a subscription, prorated at once', async () => {
    fetchMock.mockResolvedValueOnce(subscriptionOn('pri_1')).mockResolvedValueOnce(subscriptionOn('pri_2'));

    await provider.changePlan('sub_1', 'pri_2');

    expect(sent(0)).toEqual({ url: 'https://sandbox-api.paddle.com/subscriptions/sub_1?' }); // a read: no method
    expect(sent(1)).toEqual({
      url: 'https://sandbox-api.paddle.com/subscriptions/sub_1',
      method: 'PATCH',
      body: { items: [{ price_id: 'pri_2', quantity: 1 }], proration_billing_mode: 'prorated_immediately' },
    });
  });

  it('leaves a subscription that Paddle already has on that price', async () => {
    fetchMock.mockResolvedValueOnce(subscriptionOn('pri_2'));

    await provider.changePlan('sub_1', 'pri_2');

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  const refusal = (code: string) =>
    new Response(
      JSON.stringify({
        error: { type: 'request_error', code, detail: 'Refused', documentation_url: 'https://developer.paddle.com' },
        meta: {},
      }),
      { status: 400 },
    );

  it('tells a declined payment from another refusal of the change', async () => {
    fetchMock
      .mockResolvedValueOnce(subscriptionOn('pri_1'))
      .mockResolvedValueOnce(refusal('subscription_payment_declined'));
    await expect(provider.changePlan('sub_1', 'pri_2')).rejects.toThrow(PaymentDeclinedError);

    fetchMock.mockResolvedValueOnce(subscriptionOn('pri_1')).mockResolvedValueOnce(refusal('bad_request'));
    await expect(provider.changePlan('sub_1', 'pri_2')).rejects.not.toBeInstanceOf(PaymentDeclinedError);
  });

  it('opens a portal session for the subscription', async () => {
    answer({ id: 'cpls_1', urls: { general: { overview: 'https://portal.example' }, subscriptions: [] } });

    await expect(provider.portalUrl('ctm_1', 'sub_1')).resolves.toBe('https://portal.example');
    expect(sent()).toEqual({
      url: 'https://sandbox-api.paddle.com/customers/ctm_1/portal-sessions',
      method: 'POST',
      body: { subscription_ids: ['sub_1'] },
    });
  });

  // The SDK passes no signal to fetch: without a limit of our own a silent Paddle holds the request for minutes.
  it.each([
    ['createCheckout', () => provider.createCheckout({ businessId, priceId: 'pri_1' })],
    ['changePlan', () => provider.changePlan('sub_1', 'pri_2')],
    ['portalUrl', () => provider.portalUrl('ctm_1', 'sub_1')],
  ])('%s gives up after 10 s without an answer', async (_name, call) => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => {}));

    const refused = expect(call()).rejects.toThrow('Paddle: no answer');
    await vi.advanceTimersByTimeAsync(10_000);

    await refused;
  });
});
