import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

// Without the PADDLE_* env billing is off. Its own file: the env is read on import, once per file.
let app: INestApplication<App>;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

const http = () => request(app.getHttpServer());

describe('with Paddle off', () => {
  it('has no webhook', async () => {
    await http().post('/paddle/webhook').set('Paddle-Signature', 'ts=1;h1=00').send({}).expect(404);
  });

  it('lets every business book, with nothing on sale', async () => {
    const { cookie, business } = await signUpOwner(app);

    const res = await http().get(`/businesses/${business.id}/billing`).set('Cookie', cookie).expect(200);

    expect(res.body).toMatchObject({ state: 'exempt', staffLimit: null, plans: [], paddle: null });
  });

  it('has nothing to check out', async () => {
    const { cookie, business } = await signUpOwner(app);

    await http()
      .post(`/businesses/${business.id}/billing/checkout`)
      .set('Cookie', cookie)
      .send({ plan: 'PRO', interval: 'MONTH' })
      .expect(503);
  });

  it('has no client config', async () => {
    await http().get('/public/paddle').expect(404);
  });
});
