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
    // A saved subscription stays its business's whatever custom_data says now (it can be edited in Paddle), so that a
    // cancellation is never lost. Across businesses on purpose: the Paddle id is all the event has.
    const saved = await this.prisma.subscription.findUnique({
      where: { paddleSubscriptionId: subscriptionId },
      select: { businessId: true },
    });
    const businessId = saved?.businessId ?? (await this.existing(event.businessId));
    if (!businessId) {
      this.logger.warn(`Paddle subscription ${subscriptionId} proves no business of ours, skipped`);
      return;
    }

    const plan = this.plans.planOf(event.priceId);
    if (!plan && !saved) {
      // Our own checkout, so somebody paid and got nothing: for a person to sort out.
      this.logger.error(
        `Paddle subscription ${subscriptionId} of business ${businessId} has an unknown price ${event.priceId}, skipped`,
      );
      return;
    }

    const periodEnd = event.currentPeriodEndsAt?.toISOString() ?? null;
    const cancelAt = event.cancelAt?.toISOString() ?? null;
    // A price we don't sell (replaced, or a test one from the dashboard) says nothing about the plan, but a
    // cancellation must not be lost: the row keeps its plan and takes the rest.
    await (plan
      ? this.prisma.$executeRaw`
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
      : this.prisma.$executeRaw`
          UPDATE subscriptions
          SET status = ${event.status}::subscription_status, current_period_ends_at = ${periodEnd}::timestamptz,
              cancel_at = ${cancelAt}::timestamptz, event_at = ${event.occurredAt}::timestamptz, updated_at = now()
          WHERE paddle_subscription_id = ${subscriptionId} AND business_id = ${businessId}::uuid
            AND event_at < ${event.occurredAt}::timestamptz`);
  }

  private async existing(businessId: string | null): Promise<string | undefined> {
    if (!businessId) return undefined;
    const business = await this.prisma.business.findUnique({ where: { id: businessId }, select: { id: true } });
    return business?.id;
  }
}
