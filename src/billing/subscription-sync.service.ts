import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import type { SubscriptionEvent } from './payment-provider.js';
import { PlanCatalog } from './plans.js';

/**
 * Writes what Paddle says about a subscription. Idempotent by order: the row keeps the time of the last event
 * applied, and an event not newer than it (a repeat, or one that came late) changes nothing. Times go to Postgres
 * as strings: a Date would drop the microseconds that order the events.
 */
@Injectable()
export class SubscriptionSyncService {
  private readonly logger = new Logger(SubscriptionSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanCatalog,
  ) {}

  async apply(event: SubscriptionEvent): Promise<void> {
    const { subscriptionId } = event;
    const businessId = await this.businessIdOf(event);
    if (!businessId) {
      this.logger.warn(`Paddle subscription ${subscriptionId} names no business of ours, skipped`);
      return;
    }

    const plan = this.plans.planOf(event.priceId);
    const periodEnd = event.currentPeriodEndsAt?.toISOString() ?? null;
    const cancelAt = event.cancelAt?.toISOString() ?? null;
    // A price we don't sell (replaced, or a test one from the dashboard) says nothing about the plan, but a
    // cancellation must not be lost: the row keeps its plan and takes the rest.
    const written = plan
      ? await this.prisma.$executeRaw`
          INSERT INTO subscriptions (business_id, paddle_subscription_id, paddle_customer_id, status, plan, "interval",
                                     current_period_ends_at, cancel_at, event_at)
          VALUES (${businessId}::uuid, ${subscriptionId}, ${event.customerId}, ${event.status}::subscription_status,
                  ${plan.plan}::plan, ${plan.interval}::billing_interval, ${periodEnd}::timestamptz,
                  ${cancelAt}::timestamptz, ${event.occurredAt}::timestamptz)
          ON CONFLICT (paddle_subscription_id) DO UPDATE
          SET paddle_customer_id = excluded.paddle_customer_id, status = excluded.status, plan = excluded.plan,
              "interval" = excluded."interval", current_period_ends_at = excluded.current_period_ends_at,
              cancel_at = excluded.cancel_at, event_at = excluded.event_at, updated_at = now()
          WHERE subscriptions.event_at < excluded.event_at AND subscriptions.business_id = excluded.business_id`
      : await this.prisma.$executeRaw`
          UPDATE subscriptions
          SET status = ${event.status}::subscription_status, current_period_ends_at = ${periodEnd}::timestamptz,
              cancel_at = ${cancelAt}::timestamptz, event_at = ${event.occurredAt}::timestamptz, updated_at = now()
          WHERE paddle_subscription_id = ${subscriptionId} AND business_id = ${businessId}::uuid
            AND event_at < ${event.occurredAt}::timestamptz`;
    if (written === 0) await this.explain(event, businessId, plan !== null);
  }

  /** The business the event is about, if it is one of ours. */
  private async businessIdOf({ businessId, subscriptionId }: SubscriptionEvent): Promise<string | undefined> {
    if (businessId) {
      const business = await this.prisma.business.findUnique({ where: { id: businessId }, select: { id: true } });
      return business?.id;
    }
    // custom_data can be cleared in Paddle; a subscription saved before is still its business's, so that a
    // cancellation is never lost. Across businesses on purpose: the Paddle id is all the event has.
    const row = await this.prisma.subscription.findUnique({
      where: { paddleSubscriptionId: subscriptionId },
      select: { businessId: true },
    });
    return row?.businessId;
  }

  /** Why nothing was written. A late or repeated event is normal and stays quiet. */
  private async explain(event: SubscriptionEvent, businessId: string, knownPrice: boolean): Promise<void> {
    // Across businesses on purpose: the question is whose row holds this Paddle id.
    const row = await this.prisma.subscription.findUnique({
      where: { paddleSubscriptionId: event.subscriptionId },
      select: { businessId: true },
    });
    if (row && row.businessId !== businessId) {
      this.logger.warn(`Paddle subscription ${event.subscriptionId} belongs to another business, skipped`);
    } else if (!row && !knownPrice) {
      this.logger.warn(`Paddle subscription ${event.subscriptionId} has an unknown price ${event.priceId}, skipped`);
    }
  }
}
