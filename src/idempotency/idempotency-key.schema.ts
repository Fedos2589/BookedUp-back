import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

// The `Idempotency-Key` header: any string the client makes up (a UUID is typical), up to 255 characters.
const idempotencyKeySchema = z.string().min(1).max(255);

// The key a request carries, or undefined: then it is not guarded. Headers have no schema pipe in Nest, so the
// 400 is made here, in the shape of the pipe's (validationErrorSchema).
export function idempotencyKeyOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const parsed = idempotencyKeySchema.safeParse(header);
  if (parsed.success) return parsed.data;
  throw new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    message: parsed.error.issues.map((issue) => `Idempotency-Key: ${issue.message}`),
  });
}

// How long a repeat that finds the first request still running waits before answering 409 `inProgress`, as the
// `Retry-After` it is told (seconds).
export const RETRY_AFTER_SECONDS = 5;
