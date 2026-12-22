import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { PlanCatalog } from './plans.js';

const env = {
  PADDLE_PRICE_STARTER_MONTH: 'pri_starter_month',
  PADDLE_PRICE_STARTER_YEAR: 'pri_starter_year',
  PADDLE_PRICE_PRO_MONTH: 'pri_pro_month',
  PADDLE_PRICE_PRO_YEAR: 'pri_pro_year',
  PADDLE_PRICE_ADVANCED_MONTH: 'pri_advanced_month',
  PADDLE_PRICE_ADVANCED_YEAR: 'pri_advanced_year',
};

const catalog = (values: object) => new PlanCatalog(new ConfigService(values) as ConfigService<Env, true>);

describe('PlanCatalog', () => {
  it('is off without the Paddle env: nothing to sell', () => {
    const off = catalog({});

    expect(off.isOn()).toBe(false);
    expect(off.list()).toEqual([]);
    expect(off.planOf('pri_pro_month')).toBeNull();
    expect(() => off.priceId('PRO', 'MONTH')).toThrow(/Paddle is off/);
  });

  it('lists the six prices with their plan limits', () => {
    const on = catalog(env);

    expect(on.isOn()).toBe(true);
    expect(on.list()).toHaveLength(6);
    expect(on.list()).toContainEqual({ plan: 'PRO', interval: 'YEAR', priceId: 'pri_pro_year', staffLimit: 5 });
    expect(on.priceId('STARTER', 'MONTH')).toBe('pri_starter_month');
  });

  it('finds the plan and interval of every price it lists', () => {
    const on = catalog(env);

    for (const { plan, interval, priceId } of on.list()) expect(on.planOf(priceId)).toEqual({ plan, interval });
    expect(on.planOf('pri_made_in_the_dashboard')).toBeNull();
  });
});
