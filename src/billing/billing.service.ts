import { ConflictException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type Access, billingAccess } from './access.js';
import type { Billing, BillingConflict, CheckoutInput, CheckoutResult, PaddleConfig } from './billing.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider.js';
import { PlanCatalog } from './plans.js';

// Without Paddle there is nothing to pay with, so nobody is held back.
const BILLING_OFF: Access = { state: 'exempt', canBook: true, staffLimit: null };

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanCatalog,
    private readonly config: ConfigService<Env, true>,
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
  ) {}

  /** What the business may do at `now`. */
  async accessOf(businessId: string, now: Date): Promise<Access> {
    if (!this.plans.isOn()) return BILLING_OFF;
    const [business, subscription] = await Promise.all([
      this.businessOf(businessId),
      this.liveSubscription(businessId),
    ]);
    return billingAccess(business, subscription, now);
  }

  /** The billing page: the access, what is bought and what is on sale. */
  async describe(businessId: string, now: Date): Promise<Billing> {
    const [business, subscription, staffCount] = await Promise.all([
      this.businessOf(businessId),
      this.liveSubscription(businessId),
      this.prisma.staff.count({ where: { businessId, archivedAt: null } }),
    ]);
    const { state, staffLimit } = this.plans.isOn() ? billingAccess(business, subscription, now) : BILLING_OFF;
    return {
      state,
      trialEndsAt: business.trialEndsAt.toISOString(),
      staffLimit,
      staffCount,
      subscription: subscription && {
        plan: subscription.plan,
        interval: subscription.interval,
        status: subscription.status,
        currentPeriodEndsAt: subscription.currentPeriodEndsAt?.toISOString() ?? null,
        cancelAt: subscription.cancelAt?.toISOString() ?? null,
      },
      plans: this.plans.list(),
      paddle: this.paddleConfig(),
    };
  }

  /** A new subscription; one that is already live is changed, not bought again. */
  async checkout(businessId: string, { plan, interval }: CheckoutInput): Promise<CheckoutResult> {
    if (!this.plans.isOn()) throw new ServiceUnavailableException('Billing is off');
    if (await this.liveSubscription(businessId)) {
      const body: BillingConflict = {
        statusCode: 409,
        error: 'Conflict',
        code: 'conflict',
        message: 'Already subscribed',
        field: 'plan',
      };
      throw new ConflictException(body);
    }
    return this.payments.createCheckout({ businessId, priceId: this.plans.priceId(plan, interval) });
  }

  /** null when billing is off. */
  paddleConfig(): PaddleConfig | null {
    const environment = this.config.get('PADDLE_ENVIRONMENT', { infer: true });
    const clientToken = this.config.get('PADDLE_CLIENT_TOKEN', { infer: true });
    return environment && clientToken ? { environment, clientToken } : null;
  }

  private businessOf(businessId: string) {
    return this.prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { billingExempt: true, trialEndsAt: true },
    });
  }

  /** PAUSED and CANCELED rows count as none; of several (two checkouts raced) the latest heard of wins. */
  private liveSubscription(businessId: string) {
    return this.prisma.subscription.findFirst({
      where: { businessId, status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } },
      orderBy: { eventAt: 'desc' },
    });
  }
}
