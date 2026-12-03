import { describe, expect, it } from 'vitest';
import { isTooFar } from './booking-horizon.js';

// 3 Dec 21:30Z is already 4 Dec 00:30 in Moscow (UTC+3), so the last day to book is 4 Jan.
const now = new Date('2026-12-03T21:30:00.000Z');

describe('isTooFar', () => {
  it('allows the whole of today + 31 days on the business clock, and not a minute of the next day', () => {
    expect(isTooFar('Europe/Moscow', new Date('2027-01-04T20:59:00.000Z'), now)).toBe(false);
    expect(isTooFar('Europe/Moscow', new Date('2027-01-04T21:00:00.000Z'), now)).toBe(true);
  });

  it('counts the days on the business clock, not on UTC', () => {
    // Kiritimati is UTC+14: it is already 4 Dec 11:30 there, so the last day is 4 Jan their time.
    expect(isTooFar('Pacific/Kiritimati', new Date('2027-01-04T09:00:00.000Z'), now)).toBe(false);
    expect(isTooFar('Pacific/Kiritimati', new Date('2027-01-04T10:00:00.000Z'), now)).toBe(true);
  });
});
