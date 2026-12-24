import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, Environment, Paddle } from '@paddle/paddle-node-sdk';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import type { Env } from '../config/env.js';
import { SubscriptionStatus } from '../generated/prisma/enums.js';
import {
  InvalidWebhookSignatureError,
  PaymentDeclinedError,
  type PaymentProvider,
  type SubscriptionEvent,
} from './payment-provider.js';

const REQUEST_TIMEOUT_MS = 10_000;

const eventType = z.object({ event_type: z.string() });

// The fields we use, read from the body itself: the SDK's entities take whatever comes on trust.
const subscriptionEvent = z.object({
  occurred_at: z.iso.datetime({ offset: true }),
  data: z.object({
    id: z.string(),
    customer_id: z.string(),
    status: z
      .string()
      .transform((status) => status.toUpperCase())
      .pipe(z.enum(SubscriptionStatus)),
    custom_data: z.unknown(),
    items: z.array(z.object({ price: z.object({ id: z.string() }).nullish() })),
    current_billing_period: z.object({ ends_at: z.string() }).nullish(),
    scheduled_change: z.object({ action: z.string(), effective_at: z.string() }).nullish(),
  }),
});

// Anyone can open a checkout with the public client token and name any business: `sig` proves the checkout is ours.
const customData = z.object({ businessId: z.uuid(), sig: z.string() });

const dateOrNull = (value: string | undefined): Date | null => (value ? new Date(value) : null);

/** Paddle Billing. Callers check `PlanCatalog.isOn()` first: without the PADDLE_* env every method throws. */
@Injectable()
export class PaddleProvider implements PaymentProvider {
  private readonly logger = new Logger(PaddleProvider.name);
  private readonly paddle: Paddle | null;
  private readonly webhookSecret: string;

  constructor(config: ConfigService<Env, true>) {
    const apiKey = config.get('PADDLE_API_KEY', { infer: true });
    this.paddle = apiKey
      ? new Paddle(apiKey, {
          environment:
            config.get('PADDLE_ENVIRONMENT', { infer: true }) === 'production'
              ? Environment.production
              : Environment.sandbox,
        })
      : null;
    this.webhookSecret = config.get('PADDLE_WEBHOOK_SECRET', { infer: true }) ?? '';
  }

  async createCheckout(input: { businessId: string; priceId: string }): Promise<{ transactionId: string }> {
    const transaction = await this.answered(
      this.client.transactions.create({
        items: [{ priceId: input.priceId, quantity: 1 }],
        customData: { businessId: input.businessId, sig: this.signatureOf(input.businessId) },
      }),
    );
    return { transactionId: transaction.id };
  }

  async changePlan(subscriptionId: string, priceId: string): Promise<void> {
    // Asked of Paddle, not of our row: that one is behind until the webhook of the last change arrives.
    const current = await this.answered(this.client.subscriptions.get(subscriptionId));
    if (current.items[0]?.price?.id === priceId) return;
    try {
      await this.answered(
        this.client.subscriptions.update(subscriptionId, {
          items: [{ priceId, quantity: 1 }],
          prorationBillingMode: 'prorated_immediately',
        }),
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === 'subscription_payment_declined') {
        throw new PaymentDeclinedError({ cause: error });
      }
      throw error;
    }
  }

  async parseWebhook(rawBody: string, signature: string): Promise<SubscriptionEvent | null> {
    // The SDK throws, not answers false, on a header it cannot split.
    const signed = await this.client.webhooks
      .isSignatureValid(rawBody, this.webhookSecret, signature)
      .catch(() => false);
    if (!signed) throw new InvalidWebhookSignatureError();

    const body: unknown = JSON.parse(rawBody);
    const type = eventType.safeParse(body);
    if (!type.success || !type.data.event_type.startsWith('subscription.')) return null;

    const event = subscriptionEvent.safeParse(body);
    if (!event.success) {
      this.logger.warn({ err: event.error }, `Unreadable Paddle ${type.data.event_type} event, skipped`);
      return null;
    }

    const { data } = event.data;
    const change = data.scheduled_change;
    return {
      occurredAt: event.data.occurred_at,
      subscriptionId: data.id,
      customerId: data.customer_id,
      businessId: this.signedBusinessId(data.custom_data),
      status: data.status,
      // No price on the item: unknown to the catalog, as any price made outside it.
      priceId: data.items[0]?.price?.id ?? '',
      currentPeriodEndsAt: dateOrNull(data.current_billing_period?.ends_at),
      cancelAt: dateOrNull(change?.action === 'cancel' ? change.effective_at : undefined),
    };
  }

  private signedBusinessId(data: unknown): string | null {
    const named = customData.safeParse(data);
    if (!named.success) return null;
    const { businessId, sig } = named.data;
    const [given, expected] = [Buffer.from(sig), Buffer.from(this.signatureOf(businessId))];
    return given.length === expected.length && timingSafeEqual(given, expected) ? businessId : null;
  }

  // The webhook secret serves as the key; the prefix keeps these apart from Paddle's own signatures (`<ts>:<body>`).
  private signatureOf(businessId: string): string {
    return createHmac('sha256', this.webhookSecret).update(`checkout:${businessId}`).digest('hex');
  }

  /**
   * The SDK passes no signal to fetch and has no timeout. The request is not cancelled: it may still be applied, and
   * the webhook brings the outcome.
   */
  private async answered<T>(request: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Paddle: no answer in time; the request may still be applied')),
        REQUEST_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([request, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  private get client(): Paddle {
    if (!this.paddle) throw new Error('Paddle is off: set the PADDLE_* env');
    return this.paddle;
  }
}
