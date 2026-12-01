import { TerminusModule } from '@nestjs/terminus';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor.js';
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
      DependencyHealthIndicator,
      { provide: PrismaService, useValue: { $queryRaw: answer(database) } },
      { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: { getJobCounts: answer(redis) } },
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
    expect(res.body.status).toBe('error');
    await app.close();
  });
});
