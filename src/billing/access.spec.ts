import { billingAccess, STAFF_LIMIT } from './access.js';

const now = new Date('2030-01-15T12:00:00Z');
const running = { billingExempt: false, trialEndsAt: new Date('2030-01-20T00:00:00Z') };
const over = { billingExempt: false, trialEndsAt: new Date('2030-01-01T00:00:00Z') };

describe('billingAccess', () => {
  it('lets an exempt business book with no limit, even with an expired trial or a subscription', () => {
    const exempt = { ...over, billingExempt: true };
    const expected = { state: 'exempt', canBook: true, staffLimit: null };

    expect(billingAccess(exempt, null, now)).toEqual(expected);
    expect(billingAccess(exempt, { status: 'ACTIVE', plan: 'STARTER' }, now)).toEqual(expected);
  });

  it('gives a running trial everything, with no limit', () => {
    expect(billingAccess(running, null, now)).toEqual({ state: 'trial', canBook: true, staffLimit: null });
  });

  it.each(['ACTIVE', 'TRIALING'] as const)('counts a %s subscription as active, with the plan limit', (status) => {
    expect(billingAccess(running, { status, plan: 'PRO' }, now)).toEqual({
      state: 'active',
      canBook: true,
      staffLimit: STAFF_LIMIT.PRO,
    });
  });

  it('keeps booking and the plan limit while Paddle retries a late payment', () => {
    expect(billingAccess(over, { status: 'PAST_DUE', plan: 'STARTER' }, now)).toEqual({
      state: 'pastDue',
      canBook: true,
      staffLimit: 1,
    });
  });

  it('refuses bookings once the trial is over, without limiting masters', () => {
    const expected = { state: 'expired', canBook: false, staffLimit: null };

    expect(billingAccess(over, null, now)).toEqual(expected);
    expect(billingAccess({ billingExempt: false, trialEndsAt: now }, null, now)).toEqual(expected);
  });

  it.each(['PAUSED', 'CANCELED'] as const)('counts a %s subscription as none', (status) => {
    expect(billingAccess(over, { status, plan: 'PRO' }, now).state).toBe('expired');
    expect(billingAccess(running, { status, plan: 'PRO' }, now).state).toBe('trial');
  });

  it('has the limits 1, 5 and none', () => {
    expect(STAFF_LIMIT).toEqual({ STARTER: 1, PRO: 5, ADVANCED: null });
  });
});
