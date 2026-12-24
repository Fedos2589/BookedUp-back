import { z } from 'zod';

// The version of the Terms the form showed: its effective date, as the front names it. Optional
// while installed PWAs may still run a front that doesn't send it (E14, J7b makes it required).
export const termsVersionSchema = z.string().trim().min(1).max(20).optional();

// Both columns or neither (a CHECK says the same).
export const termsAcceptance = (termsVersion: string | undefined) =>
  termsVersion ? { termsVersion, termsAcceptedAt: new Date() } : {};
