import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { BillingInterval, Plan } from '../generated/prisma/enums.js';
import { STAFF_LIMIT } from './access.js';

export interface PlanPrice {
  plan: Plan;
  interval: BillingInterval;
  priceId: string;
  staffLimit: number | null;
}

/** The plans on sale: which Paddle price stands for which plan and interval, from the env. */
@Injectable()
export class PlanCatalog {
  private readonly prices: PlanPrice[];

  constructor(config: ConfigService<Env, true>) {
    this.prices = Object.values(Plan).flatMap((plan) =>
      Object.values(BillingInterval).flatMap((interval) => {
        const priceId = config.get(`PADDLE_PRICE_${plan}_${interval}`, { infer: true });
        return priceId ? [{ plan, interval, priceId, staffLimit: STAFF_LIMIT[plan] }] : [];
      }),
    );
  }

  /** Whether billing is on: the env check (all PADDLE_* or none) makes the prices stand for the whole block. */
  isOn(): boolean {
    return this.prices.length > 0;
  }

  list(): PlanPrice[] {
    return this.prices;
  }

  priceId(plan: Plan, interval: BillingInterval): string {
    const price = this.prices.find((p) => p.plan === plan && p.interval === interval);
    if (!price) throw new Error('Paddle is off: there is no price to sell');
    return price.priceId;
  }

  planOf(priceId: string): { plan: Plan; interval: BillingInterval } | null {
    const price = this.prices.find((p) => p.priceId === priceId);
    return price ? { plan: price.plan, interval: price.interval } : null;
  }
}
