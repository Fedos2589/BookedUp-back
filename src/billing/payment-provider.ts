import type { SubscriptionStatus } from '../generated/prisma/enums.js';

/** Who takes the money (as `Channel` in notifications): the only implementation is Paddle. */
export interface PaymentProvider {
  createCheckout(input: { businessId: string; priceId: string }): Promise<{ transactionId: string }>;
  /**
   * Charges or credits the difference at once (prorated_immediately); nothing for a subscription the provider already
   * has on that price. Throws `PaymentDeclinedError` when the charge is declined.
   */
  changePlan(subscriptionId: string, priceId: string): Promise<void>;
  /**
   * null: not a subscription.* event, or one it cannot read (logged). Throws `InvalidWebhookSignatureError` on a bad
   * signature.
   */
  parseWebhook(rawBody: string, signature: string): Promise<SubscriptionEvent | null>;
}

export interface SubscriptionEvent {
  /** The provider's timestamp as sent (ISO 8601): a Date would drop the microseconds that order events. */
  occurredAt: string;
  subscriptionId: string;
  customerId: string;
  /** The business whose checkout we opened; null when the event does not prove it names one of ours. */
  businessId: string | null;
  status: SubscriptionStatus;
  priceId: string;
  currentPeriodEndsAt: Date | null;
  cancelAt: Date | null;
}

export class InvalidWebhookSignatureError extends Error {
  constructor() {
    super('Webhook signature verification failed');
  }
}

export class PaymentDeclinedError extends Error {
  constructor(options?: ErrorOptions) {
    super('The payment was declined', options);
  }
}

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
