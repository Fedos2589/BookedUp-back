import { TerminusModule } from '@nestjs/terminus';
import { getQueueToken } from '@nestjs/bullmq';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor.js';
import { AllExceptionsFilter } from '../common/all-exceptions.filter.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';
import { DependencyHealthIndicator } from './dependency.health.js';

// The real indicator and controller; only what they ask — Postgres and the queue's Redis — is faked.
async function appWith(database: 'up' | 'down', redis: 'up' | 'down') {
  const answer = (state: 'up' | 'down') => () =>
    state === 'up' ? Promise.resolve([]) : Promise.reject(new Error('down'));
  const moduleRef = await Test.createTestingModule({
    imports: [TerminusModule],
    controllers: [HealthController],
    providers: [
      { provide: APP_FILTER, useClass: AllExceptionsFilter },
      DependencyHealthIndicator,
      { provide: PrismaService, useValue: { $queryRaw: answer(database) } },
      { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: { getWaitingCount: answer(redis) } },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

describe('GET /health', () => {
  it('is 200 when Postgres and Redis answer', async () => {
    const app = await appWith('up', 'up');
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', details: { database: { status: 'up' }, redis: { status: 'up' } } });
    await app.close();
  });

  it.each([
    ['down', 'up'],
    ['up', 'down'],
  ] as const)('is 503 when database is %s and redis is %s', async (database, redis) => {
    const app = await appWith(database, redis);
    const res = await request(app.getHttpServer()).get('/health').expect(503);
    // As terminus builds it, not wrapped in the error envelope of the global filter.
    expect(res.body).toMatchObject({ status: 'error' });
    expect(res.body).not.toHaveProperty('code');
    expect(typeof res.body.error).toBe('object');
    await app.close();
  });
});
