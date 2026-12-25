import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplication, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getStorageToken, type ThrottlerStorage } from '@nestjs/throttler';
import { inject } from 'vitest';

import { configureApp } from '../src/app.setup.js';
import type { Env } from '../src/config/env.js';
import { Mailer } from '../src/mail/mailer.js';

// Counts nothing: suites sign up many owners from one address. The rate-limit tests ask
// for the real counters with { throttle: true }.
const noLimits: ThrottlerStorage = {
  increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

// Never reaches Resend, whatever key the developer's .env holds: every sign-up mails a letter. A class, not a spy:
// `vi.restoreAllMocks()` in a suite would take a spy off.
class SilentMailer extends Mailer {
  override send() {
    return Promise.resolve('sent' as const);
  }
}

// The whole app against the integration test database, with a cheap password hasher.
// `databaseUrl` picks another database of the container (a suite that must not share one).
// `controllers` adds test-only routes (what a route with no check gets, say).
// AppModule is imported only after DATABASE_URL points at the test container: the config
// module reads the environment when it is imported.
// `secureCookie` is set here, not left to the developer's .env: with SESSION_COOKIE_SECURE=false
// there the cookie would be `sid` and every test looking for `__Host-sid` would fail.
export async function createTestApp({
  throttle = false,
  controllers = [] as Type[],
  secureCookie = true,
  databaseUrl = inject('databaseUrl'),
} = {}): Promise<INestApplication> {
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.SESSION_COOKIE_SECURE = String(secureCookie);
  // No queue worker in tests: they call the services directly.
  process.env.NOTIFICATIONS_WORKER = 'false';

  const { AppModule } = await import('../src/app.module.js');
  let builder = Test.createTestingModule({ imports: [AppModule], controllers })
    .overrideProvider(PasswordHasher)
    .useValue(new PasswordHasher({ logN: 10 }))
    .overrideProvider(Mailer)
    .useFactory({ inject: [ConfigService], factory: (config: ConfigService<Env, true>) => new SilentMailer(config) });
  if (!throttle) builder = builder.overrideProvider(getStorageToken()).useValue(noLimits);
  const moduleRef = await builder.compile();

  const app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true }));
  await app.init();
  return app;
}
