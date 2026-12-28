import {
  AuthenticationStorage,
  type EmailTokenPurpose,
  type EmailTokenRecord,
  type EmailTokenStore,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';

import type { EmailToken } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Mailed tokens (password reset and email confirmation links) for @nestjs/authentication, in Postgres. Anyone can ask for a link, so the
// table stays bounded when a token is saved: tokens that have run out go, and past `cap` per purpose those that
// expire first. `consumeEmailToken` is one DELETE … RETURNING, so a link works once under any number of API
// instances; test/email-token-store.int-spec.ts runs the package's contract suite, races included.
@Injectable()
export class PrismaEmailTokenStore implements EmailTokenStore {
  // Settable so the suite can check the cap without 10 000 rows.
  cap = 10_000;

  constructor(
    private readonly prisma: PrismaService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ emailTokens: this });
  }

  async saveEmailToken(record: EmailTokenRecord): Promise<void> {
    const { fingerprint, ...rest } = record;
    // One transaction: a failed sweep must not leave a token the caller was told nothing about.
    await this.prisma.$transaction(async (tx) => {
      await tx.emailToken.create({ data: { ...rest, ...(fingerprint !== undefined && { fingerprint }) } });
      await tx.emailToken.deleteMany({ where: { expiresAt: { lte: record.createdAt } } });
      await tx.$executeRaw`
        DELETE FROM email_tokens WHERE id IN (
          SELECT id FROM email_tokens WHERE purpose = ${record.purpose}
          ORDER BY expires_at DESC, id OFFSET ${this.cap})`;
    });
  }

  async consumeEmailToken(id: string, purpose: EmailTokenPurpose): Promise<EmailTokenRecord | undefined> {
    const rows = await this.prisma.$queryRaw<EmailToken[]>`
      DELETE FROM email_tokens WHERE id = ${id} AND purpose = ${purpose}
      RETURNING id, purpose, user_id AS "userId", email, fingerprint, created_at AS "createdAt", expires_at AS "expiresAt"`;
    const row = rows[0];
    return row && toRecord(row);
  }

  async deleteUserEmailTokens(userId: string, purpose: EmailTokenPurpose): Promise<void> {
    await this.prisma.emailToken.deleteMany({ where: { userId, purpose } });
  }
}

// Optional fields come back absent, never null (the contract).
function toRecord({ fingerprint, purpose, ...token }: EmailToken): EmailTokenRecord {
  return { ...token, purpose: purpose as EmailTokenPurpose, ...(fingerprint !== null && { fingerprint }) };
}
