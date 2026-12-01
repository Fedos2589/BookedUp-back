import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';

describe('API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://u:p@localhost:5432/db';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    process.env.NOTIFICATIONS_WORKER = 'false';
    // Imported only now: ConfigModule validates the environment when app.module is
    // loaded, so a static import would run before the defaults above (a fresh clone
    // without .env failed with "Invalid environment").
    const { AppModule } = await import('../src/app.module.js');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  // No database here, and Redis may or may not run on the machine: what matters is that the app boots and
  // /health, public, tells which dependency is down. 200 with both up is covered by the unit spec.
  it('GET /health answers without signing in and names the dependencies', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect([200, 503]).toContain(res.status);
    expect(res.body.details).toHaveProperty('database');
    expect(res.body.details).toHaveProperty('redis');
  });
});
