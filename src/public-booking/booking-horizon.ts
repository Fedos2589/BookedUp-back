import { addDays, dateOfWall, type LocalDate, todayIn, wallAt } from '../schedule/local-time.js';

// The last day a visitor may book or move to: today + 31 on the business's clock (3 Dec → 3 Jan).
export const MAX_DAYS_AHEAD = 31;

export const lastBookableDay = (timeZone: string, now: Date): LocalDate =>
  addDays(todayIn(timeZone, now), MAX_DAYS_AHEAD);

export const isTooFar = (timeZone: string, startsAt: Date, now: Date): boolean =>
  dateOfWall(wallAt(timeZone, startsAt.getTime())) > lastBookableDay(timeZone, now);
