import type { Plan, SubscriptionStatus } from '../generated/prisma/enums.js';

/** Active masters a plan allows; null = no limit. */
export const STAFF_LIMIT: Record<Plan, number | null> = { STARTER: 1, PRO: 5, ADVANCED: null };

export type BillingState = 'exempt' | 'trial' | 'active' | 'pastDue' | 'expired';

export interface Access {
  state: BillingState;
  canBook: boolean;
  staffLimit: number | null;
}

/**
 * What a business may do now. A subscription wins over a running trial; `PAST_DUE` still counts (Paddle is retrying
 * the card), `PAUSED` and `CANCELED` count as none. An expired business keeps adding masters: only bookings stop.
 */
export function billingAccess(
  business: { billingExempt: boolean; trialEndsAt: Date },
  subscription: { status: SubscriptionStatus; plan: Plan } | null,
  now: Date,
): Access {
  if (business.billingExempt) return { state: 'exempt', canBook: true, staffLimit: null };

  if (subscription && subscription.status !== 'PAUSED' && subscription.status !== 'CANCELED') {
    const state = subscription.status === 'PAST_DUE' ? 'pastDue' : 'active';
    return { state, canBook: true, staffLimit: STAFF_LIMIT[subscription.plan] };
  }

  if (now < business.trialEndsAt) return { state: 'trial', canBook: true, staffLimit: null };

  return { state: 'expired', canBook: false, staffLimit: null };
}
