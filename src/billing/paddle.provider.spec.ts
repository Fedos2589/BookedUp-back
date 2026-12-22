import { createHmac, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { PaddleProvider } from './paddle.provider.js';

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

  it('throws on a bad signature', async () => {
    const raw = body('subscription.updated');

    await expect(provider.parseWebhook(`${raw} `, sign(raw))).rejects.toThrow();
  });
});
