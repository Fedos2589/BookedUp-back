import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { PaymentRequiredError } from '../common/api-errors.js';
import type { Env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type Access, billingAccess } from './access.js';
import type {
  Billing,
  BillingConflict,
  CheckoutInput,
  CheckoutResult,
  PaddleConfig,
  PortalResult,
} from './billing.schema.js';
import { PAYMENT_PROVIDER, PaymentDeclinedError, type PaymentProvider } from './payment-provider.js';
import { PlanCatalog } from './plans.js';

// Without Paddle there is nothing to pay with, so nobody is held back.
const BILLING_OFF: Access = { state: 'exempt', canBook: true, staffLimit: null };

const conflict = (message: string) => {
  const body: BillingConflict = { statusCode: 409, error: 'Conflict', code: 'conflict', message, field: 'plan' };
  return new ConflictException(body);
};

const paymentRequired = (code: PaymentRequiredError['code'], message: string) => {
  const body: PaymentRequiredError = { statusCode: 402, error: 'Payment Required', code, message };
  return new HttpException(body, HttpStatus.PAYMENT_REQUIRED);
};

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanCatalog,
    private readonly config: ConfigService<Env, true>,
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
  ) {}

  /** What the business may do at `now`. */
  async accessOf(businessId: string, now: Date, db: Prisma.TransactionClient = this.prisma): Promise<Access> {
    if (!this.plans.isOn()) return BILLING_OFF;
    const [business, subscription] = await Promise.all([
      this.businessOf(businessId, db),
      this.liveSubscription(businessId, now, db),
    ]);
    return billingAccess(business, subscription, now);
  }

  /** 402 unless the business takes new bookings at `now`. In a transaction, pass it: no second connection. */
  async assertCanBook(businessId: string, now: Date, db?: Prisma.TransactionClient): Promise<void> {
    if ((await this.accessOf(businessId, now, db)).canBook) return;
    throw paymentRequired('subscriptionRequired', 'A subscription is needed to take new bookings');
  }

  /** 402 unless the plan has room for one more active master. The caller keeps others from taking it meanwhile. */
  async assertStaffRoom(businessId: string, now: Date, db: Prisma.TransactionClient): Promise<void> {
    const { staffLimit } = await this.accessOf(businessId, now, db);
    if (staffLimit === null) return;
    if ((await db.staff.count({ where: { businessId, archivedAt: null } })) < staffLimit) return;
    throw paymentRequired('staffLimit', 'The plan has no room for one more master');
  }

  /** The billing page: the access, what is bought and what is on sale. */
  async describe(businessId: string, now: Date): Promise<Billing> {
    const [business, subscription, everSubscribed, staffCount] = await Promise.all([
      this.businessOf(businessId),
      this.liveSubscription(businessId, now),
      this.everSubscribed(businessId),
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
      everSubscribed,
      plans: this.plans.list(),
      paddle: this.paddleConfig(),
    };
  }

  /** A new subscription; one that is already live is changed, not bought again. */
  async checkout(businessId: string, { plan, interval }: CheckoutInput, now: Date): Promise<CheckoutResult> {
    if (!this.plans.isOn()) throw new ServiceUnavailableException('Billing is off');
    if (await this.liveSubscription(businessId, now)) throw conflict('Already subscribed');
    return this.fromPaddle(this.payments.createCheckout({ businessId, priceId: this.plans.priceId(plan, interval) }));
  }

  /** Moves the live subscription to another price. The row changes only when the webhook brings the news. */
  async changePlan(businessId: string, { plan, interval }: CheckoutInput, now: Date): Promise<void> {
    if (!this.plans.isOn()) throw new ServiceUnavailableException('Billing is off');
    const subscription = await this.liveSubscription(businessId, now);
    if (!subscription) throw conflict('No live subscription');
    // Paddle refuses item changes in these states, and takes only `do_not_bill` during its own trial.
    if (subscription.cancelAt || subscription.status === 'PAST_DUE') {
      throw conflict('Resume the subscription or fix the payment in the portal');
    }
    if (subscription.status === 'TRIALING') throw conflict('The plan can be changed once the trial ends');
    // The row may be behind Paddle, so it cannot say there is nothing to change: the provider asks.
    await this.fromPaddle(
      this.payments.changePlan(subscription.paddleSubscriptionId, this.plans.priceId(plan, interval)),
    );
  }

  /**
   * Paddle's page for the card, the invoices and the cancel; a lapsed subscription still has invoices. Not a link that
   * signs in: Paddle ties a payment to the customer of the email typed in the checkout, which may be somebody else's.
   */
  async portal(businessId: string): Promise<PortalResult> {
    const url = this.config.get('PADDLE_PORTAL_URL', { infer: true });
    if (!url) throw new ServiceUnavailableException('Billing is off');
    if (!(await this.everSubscribed(businessId))) throw conflict('No subscription');
    return { url };
  }

  /** null when billing is off. */
  paddleConfig(): PaddleConfig | null {
    const environment = this.config.get('PADDLE_ENVIRONMENT', { infer: true });
    const clientToken = this.config.get('PADDLE_CLIENT_TOKEN', { infer: true });
    return environment && clientToken ? { environment, clientToken } : null;
  }

  /** Paddle failing or not answering is not our bug: 502, so the front can say «try later». */
  private async fromPaddle<T>(request: Promise<T>): Promise<T> {
    try {
      return await request;
    } catch (error) {
      this.logger.warn({ err: error }, 'Paddle request failed');
      // A card to fix is the owner's to act on, not a «try later».
      if (error instanceof PaymentDeclinedError) throw conflict('Fix the payment in the portal');
      throw new BadGatewayException('Payment service unavailable');
    }
  }

  private businessOf(businessId: string, db: Prisma.TransactionClient = this.prisma) {
    return db.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { billingExempt: true, trialEndsAt: true },
    });
  }

  /** Any row, whatever its status: the portal still has its invoices, and a paused one can be resumed there. */
  private async everSubscribed(businessId: string): Promise<boolean> {
    return (await this.prisma.subscription.findFirst({ where: { businessId }, select: { id: true } })) !== null;
  }

  /**
   * PAUSED and CANCELED rows count as none, and so does one whose scheduled cancel has passed: the webhook that says
   * so may be lost. Of several (two checkouts raced) one that goes on beats a cancelling
   * one, then the latest bought: the order must not move with every event Paddle sends.
   */
  private liveSubscription(businessId: string, now: Date, db: Prisma.TransactionClient = this.prisma) {
    return db.subscription.findFirst({
      where: {
        businessId,
        status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
        OR: [{ cancelAt: null }, { cancelAt: { gt: now } }],
      },
      orderBy: [{ cancelAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
    });
  }
}
