import { ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import type { Prisma } from '../generated/prisma/client.js';
import { WAIT_MS } from './idempotency-key.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';

const KEPT_MS = 24 * 60 * 60 * 1000;

// Same value, same text: object keys are sorted, so `{a, b}` and `{b, a}` are one request.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

const hashOf = (body: unknown) => createHash('sha256').update(canonical(body)).digest('hex');

// Postgres 55P03 (lock_not_available) as the driver adapter reports it.
const isLockTimeout = (error: unknown) =>
  JSON.stringify((error as { meta?: unknown }).meta ?? {}).includes('55P03') ||
  /lock timeout/i.test(String((error as { message?: unknown }).message));

// What a key's row says to a request with this body: its answer, or 422 if the body is another one.
function answerOf<T>(stored: { bodyHash: string; response: unknown }, bodyHash: string): T {
  if (stored.bodyHash !== bodyHash) {
    throw new UnprocessableEntityException({
      statusCode: 422,
      error: 'Unprocessable Entity',
      message: 'This Idempotency-Key was already used with another request body',
      code: 'idempotencyKeyReused',
    });
  }
  return stored.response as T;
}

// A POST that may be sent twice (a double click, a retry after a lost response) does its work once.
// It runs inside the caller's transaction, so the key, the work and the stored response commit together:
// there is no «in progress» state to get stuck in. A second call with the same key waits on the unique
// index until the first transaction ends, then answers what the first stored (or, if the first rolled
// back, does the work itself).
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T extends Prisma.InputJsonValue>(
    tx: Prisma.TransactionClient,
    businessId: string,
    key: string,
    body: unknown,
    work: () => Promise<T>,
    waitMs = WAIT_MS,
  ): Promise<T> {
    const bodyHash = hashOf(body);
    // $queryRaw, not `create`: a unique violation would abort the transaction, ON CONFLICT does not.
    // The wait is for this insert only: the setting the transaction had comes back after it.
    const [{ before }] = await tx.$queryRaw<[{ before: string }]>`
      SELECT current_setting('lock_timeout') AS before, set_config('lock_timeout', ${`${waitMs}ms`}, true)`;
    let inserted: { id: string }[];
    try {
      inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO idempotency_keys (business_id, key, body_hash)
        VALUES (${businessId}::uuid, ${key}, ${bodyHash})
        ON CONFLICT (business_id, key) DO NOTHING
        RETURNING id`;
    } catch (error) {
      if (isLockTimeout(error)) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: 'The first request with this Idempotency-Key is still running',
          code: 'inProgress',
        });
      }
      throw error;
    }
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${before}, true)`;

    if (inserted.length === 0) {
      const stored = await tx.idempotencyKey.findUniqueOrThrow({
        where: { businessId_key: { businessId, key } },
        select: { bodyHash: true, response: true },
      });
      return answerOf<T>(stored, bodyHash);
    }

    const response = await work();
    await tx.idempotencyKey.update({ where: { id: inserted[0]!.id }, data: { response } });
    return response;
  }

  // The stored answer of a finished request with this key, or undefined if there is none. For a caller that looks
  // for something the first request has changed (a free master, a free slot) before it would reach `run`.
  async replayOf<T extends Prisma.InputJsonValue>(
    businessId: string,
    key: string,
    body: unknown,
  ): Promise<T | undefined> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { businessId_key: { businessId, key } },
      select: { bodyHash: true, response: true },
    });
    return stored?.response == null ? undefined : answerOf<T>(stored, hashOf(body));
  }

  // Keys a day old are forgotten: a retry later than that is a new request.
  async purgeExpired(now: Date): Promise<number> {
    const { count } = await this.prisma.idempotencyKey.deleteMany({
      where: { createdAt: { lte: new Date(now.getTime() - KEPT_MS) } },
    });
    return count;
  }
}
