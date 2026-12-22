import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Environment, Paddle, type SubscriptionNotification } from '@paddle/paddle-node-sdk';
import { z } from 'zod';

import type { Env } from '../config/env.js';
import type { SubscriptionStatus } from '../generated/prisma/enums.js';
import type { PaymentProvider, SubscriptionEvent } from './payment-provider.js';

const STATUS: Record<SubscriptionNotification['status'], SubscriptionStatus> = {
  active: 'ACTIVE',
  trialing: 'TRIALING',
  past_due: 'PAST_DUE',
  paused: 'PAUSED',
  canceled: 'CANCELED',
};

// Anyone can open a checkout with the public client token, so custom_data is not ours until checked.
const customData = z.object({ businessId: z.uuid() });

const dateOrNull = (value: string | undefined): Date | null => (value ? new Date(value) : null);

/** Paddle Billing. Callers check `PlanCatalog.isOn()` first: without the PADDLE_* env every method throws. */
@Injectable()
export class PaddleProvider implements PaymentProvider {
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
    const transaction = await this.client.transactions.create({
      items: [{ priceId: input.priceId, quantity: 1 }],
      customData: { businessId: input.businessId },
    });
    return { transactionId: transaction.id };
  }

  async changePlan(subscriptionId: string, priceId: string): Promise<void> {
    await this.client.subscriptions.update(subscriptionId, {
      items: [{ priceId, quantity: 1 }],
      prorationBillingMode: 'prorated_immediately',
    });
  }

  async portalUrl(customerId: string, subscriptionId: string): Promise<string> {
    const session = await this.client.customerPortalSessions.create(customerId, [subscriptionId]);
    return session.urls.general.overview;
  }

  async parseWebhook(rawBody: string, signature: string): Promise<SubscriptionEvent | null> {
    const event = await this.client.webhooks.unmarshal(rawBody, this.webhookSecret, signature);
    if (!event.eventType.startsWith('subscription.')) return null;

    const subscription = event.data as SubscriptionNotification;
    const owner = customData.safeParse(subscription.customData);
    const change = subscription.scheduledChange;
    return {
      occurredAt: event.occurredAt,
      subscriptionId: subscription.id,
      customerId: subscription.customerId,
      businessId: owner.success ? owner.data.businessId : null,
      status: STATUS[subscription.status],
      // No price on the item: unknown to the catalog, as any price made outside it.
      priceId: subscription.items[0]?.price?.id ?? '',
      currentPeriodEndsAt: dateOrNull(subscription.currentBillingPeriod?.endsAt),
      cancelAt: dateOrNull(change?.action === 'cancel' ? change.effectiveAt : undefined),
    };
  }

  private get client(): Paddle {
    if (!this.paddle) throw new Error('Paddle is off: set the PADDLE_* env');
    return this.paddle;
  }
}
