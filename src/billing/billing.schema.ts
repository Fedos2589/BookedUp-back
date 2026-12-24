import { z } from 'zod';

import { conflictErrorSchema } from '../common/api-errors.js';
import { BillingInterval, Plan, SubscriptionStatus } from '../generated/prisma/enums.js';

// What Paddle.js needs in the browser: both are public.
export const paddleConfigSchema = z.object({
  environment: z.enum(['sandbox', 'production']),
  clientToken: z.string(),
});

export type PaddleConfig = z.infer<typeof paddleConfigSchema>;

const planPriceSchema = z.object({
  plan: z.enum(Plan),
  interval: z.enum(BillingInterval),
  priceId: z.string(),
  staffLimit: z.number().nullable(),
});

// The pricing page has no session either: price ids are public too.
export const publicPaddleConfigSchema = paddleConfigSchema.extend({ plans: z.array(planPriceSchema) });

export type PublicPaddleConfig = z.infer<typeof publicPaddleConfigSchema>;

export const billingSchema = z.object({
  state: z.enum(['exempt', 'trial', 'active', 'pastDue', 'expired']),
  trialEndsAt: z.iso.datetime(),
  staffLimit: z.number().nullable().describe('Active masters allowed; null = no limit'),
  staffCount: z.number(),
  subscription: z
    .object({
      plan: z.enum(Plan),
      interval: z.enum(BillingInterval),
      status: z.enum(SubscriptionStatus),
      currentPeriodEndsAt: z.iso.datetime().nullable(),
      cancelAt: z.iso.datetime().nullable().describe('When the scheduled cancel takes effect'),
    })
    .nullable()
    .describe('The live subscription; null without one'),
  everSubscribed: z
    .boolean()
    .describe('Anything was ever bought, a PAUSED or CANCELED subscription included: the portal has something to show'),
  plans: z.array(planPriceSchema),
  paddle: paddleConfigSchema.nullable().describe('null = billing is off'),
});

export type Billing = z.infer<typeof billingSchema>;

// Which of the plans on sale.
export const checkoutSchema = z.object({ plan: z.enum(Plan), interval: z.enum(BillingInterval) });

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const checkoutResultSchema = z.object({
  transactionId: z.string().describe('Open with Paddle.Checkout.open({ transactionId })'),
});

export type CheckoutResult = z.infer<typeof checkoutResultSchema>;

export const portalResultSchema = z.object({
  url: z.url().describe('The sign-in page of the portal, the same for everyone'),
});

export type PortalResult = z.infer<typeof portalResultSchema>;

export const billingConflictSchema = conflictErrorSchema(['plan']);

export type BillingConflict = z.infer<typeof billingConflictSchema>;
