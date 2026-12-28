import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { ownerInput, sessionCookie } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

const http = () => request(app.getHttpServer());

// Every request from an address of its own, as someone who changes IPs would: only a limit on the account stops them.
let lastAddress = 0;
const freshAddress = () => `203.0.113.${++lastAddress}`;

const signUp = async () => {
  const body = ownerInput();
  const res = await http().post('/auth/sign-up').set('X-Forwarded-For', freshAddress()).send(body).expect(201);
  return { ...body, cookie: sessionCookie(res)! };
};

const changeEmail = (cookie: string, password: string) =>
  http()
    .put('/me/email')
    .set('Cookie', cookie)
    .set('X-Forwarded-For', freshAddress())
    .send({ email: ownerInput().email, password });

const resend = (cookie: string) =>
  http().post('/me/email/verification').set('Cookie', cookie).set('X-Forwarded-For', freshAddress());

beforeAll(async () => {
  process.env.TRUST_PROXY = '1';
  app = await createTestApp({ throttle: true });
});

afterAll(async () => {
  delete process.env.TRUST_PROXY;
  await app.close();
});

describe('the per-account limit on changing and confirming the address', () => {
  it('stops guessing the password after 20 tries an hour, from any address and even with the right one', async () => {
    const { cookie, password } = await signUp();
    for (let i = 0; i < 20; i++) await changeEmail(cookie, 'a wrong guess').expect(409);

    await changeEmail(cookie, 'a wrong guess').expect(429);
    await changeEmail(cookie, password).expect(429);
  });

  it('counts resends and changes of address together, for one account only', async () => {
    const one = await signUp();
    const another = await signUp();
    for (let i = 0; i < 20; i++) await resend(one.cookie).expect(204);

    await changeEmail(one.cookie, one.password).expect(429);
    await resend(another.cookie).expect(204);
  });
});
