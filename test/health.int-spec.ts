import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('sees the real Postgres up, without signing in', async () => {
    const res = await request(app.getHttpServer()).get('/health');

    // Redis is not part of the integration setup: 200 or 503 depends on the machine, the database must be up.
    expect(res.body.details.database).toEqual({ status: 'up' });
  });
});
