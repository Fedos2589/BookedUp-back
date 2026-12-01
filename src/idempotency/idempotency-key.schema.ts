import { BadRequestException } from '@nestjs/common';
import { ApiHeader, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { openApi } from '../common/api-errors.js';
import type { Response } from 'express';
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

// 422: the key was used for another request.
const idempotencyKeyReusedSchema = z.object({
  statusCode: z.literal(422),
  error: z.literal('Unprocessable Entity'),
  message: z.string(),
  code: z.literal('idempotencyKeyReused'),
});

// How long a repeat that finds the first request still running waits before answering 409 `inProgress`. It must
// stay well under the 5 s Prisma gives an interactive transaction: the wait is inside that transaction, and the
// repeat still has the booking itself to do if the first one rolled back.
export const WAIT_MS = 3000;

// The time a booking transaction with a key is given: the wait for a first request, then the booking itself, which
// a repeat has to do whole if the first one rolled back (Prisma's own 5 s counts from the transaction's start).
export const TRANSACTION_MS = WAIT_MS + 5000;

// What a repeat that gave up is told to wait before it tries again.
export const RETRY_AFTER_SECONDS = WAIT_MS / 1000;

// Only the controller can set a header on an error; that the first request is still running is the service's code.
export function retryAfterIfInProgress(error: unknown, res: Response): void {
  if ((error as { response?: { code?: string } }).response?.code === 'inProgress') {
    res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
  }
}

// Swagger for a route that takes the header: the header itself and the 422.
export const ApiIdempotencyKey = () => (target: object, key: string | symbol, descriptor: PropertyDescriptor) => {
  ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Any string up to 255 characters, new for each booking the person means to make. A repeat with the same key and body (a double click, a retry after a lost response) gets the first answer and books nothing more; the same key with another body is 422; while the first is still running the repeat waits, then 409 inProgress with Retry-After. Kept for 24 hours.',
  })(target, key, descriptor);
  ApiUnprocessableEntityResponse({
    description: 'This Idempotency-Key was already used with another body (code idempotencyKeyReused)',
    schema: openApi(idempotencyKeyReusedSchema),
  })(target, key, descriptor);
};
