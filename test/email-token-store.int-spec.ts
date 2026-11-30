import type { AuthenticationStorage, EmailTokenRecord, EmailTokenStore } from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';

import { PrismaEmailTokenStore } from '../src/auth/prisma-email-token.store.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';

// The database of the session contract suite (it saves tokens with fixed times in 2023, which a real save in another
// file would sweep mid-case), and a pool, so the concurrent cases really race.
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: inject('sessionContractDatabaseUrl'), max: 10 }),
});
const ignoreRegistration = { registerSource() {} } as unknown as AuthenticationStorage;

afterAll(async () => {
  await prisma.$disconnect();
});

// The suite invents user ids, but email_tokens.user_id is a foreign key to users: each invented id gets a real user
// on first use, and records read back carry the invented id again.
function withRealUsers(store: EmailTokenStore): EmailTokenStore {
  const realIds = new Map<string, Promise<string>>();
  const invented = new Map<string, string>();
  const real = (userId: string) => {
    let id = realIds.get(userId);
    if (!id) {
      id = prisma.user
        .create({ data: { email: `${randomUUID()}@contract.test`, name: 'Contract' } })
        .then((user) => (invented.set(user.id, userId), user.id));
      realIds.set(userId, id);
    }
    return id;
  };
  const back = (record: EmailTokenRecord | undefined) => record && { ...record, userId: invented.get(record.userId)! };

  return {
    saveEmailToken: async (record) => store.saveEmailToken({ ...record, userId: await real(record.userId) }),
    consumeEmailToken: async (id, purpose) => back(await store.consumeEmailToken(id, purpose)),
    deleteUserEmailTokens: async (userId, purpose) => store.deleteUserEmailTokens(await real(userId), purpose),
  };
}

const run = (maxPending?: number) => {
  const cases = authenticationStoreContract(
    async () => {
      // The cap counts every row of the purpose: each case starts from an empty table.
      if (maxPending) await prisma.emailToken.deleteMany();
      const store = new PrismaEmailTokenStore(prisma as PrismaService, ignoreRegistration);
      if (maxPending) store.cap = maxPending;
      return { emailTokens: withRealUsers(store) };
    },
    { contracts: ['emailTokens'], concurrent: true, ...(maxPending && { maxPending }) },
  );
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, contractCase) => {
    await contractCase.run();
  });
};

describe('PrismaEmailTokenStore keeps the @nestjs/authentication email token contract', () => {
  run();
});

describe('PrismaEmailTokenStore with a small cap', () => {
  run(5);
});
