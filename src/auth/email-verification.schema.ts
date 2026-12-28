import { z } from 'zod';

// The package's verification token (its randomToken(): 43 URL-safe characters); the package checks it again.
export const emailVerificationConfirmSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

export type EmailVerificationConfirm = z.infer<typeof emailVerificationConfirmSchema>;

// 404: unknown, expired or used link, or one sent to an address the account no longer has.
export const verifyLinkInvalidSchema = z.object({
  statusCode: z.literal(404),
  error: z.literal('Not Found'),
  message: z.string(),
  code: z.literal('verifyLinkInvalid'),
});
