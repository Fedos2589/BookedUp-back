import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { endTrial, signUpOwner } from './helpers.js';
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

  it('has no plan to change and no portal', async () => {
    const { cookie, business } = await signUpOwner(app);
    const url = `/businesses/${business.id}/billing`;

    await http().put(`${url}/plan`).set('Cookie', cookie).send({ plan: 'PRO', interval: 'MONTH' }).expect(503);
    await http().post(`${url}/portal`).set('Cookie', cookie).expect(503);
  });

  it('takes a booking after the trial is over', async () => {
    const { cookie, business } = await signUpOwner(app);
    const url = `/businesses/${business.id}`;
    const staff = await http().post(`${url}/staff`).set('Cookie', cookie).send({ name: 'Anna' }).expect(201);
    await http()
      .put(`${url}/staff/${staff.body.id as string}/weekly-windows`)
      .set('Cookie', cookie)
      .send({ windows: [{ weekday: 1, startMinute: 600, durationMinutes: 60, slotMinutes: 60, title: null }] })
      .expect(200);
    await endTrial(app.get(PrismaService), business.id);

    await http()
      .post(`${url}/appointments`)
      .set('Cookie', cookie)
      .send({
        staffId: staff.body.id as string,
        startsAt: '2030-01-07T07:00:00.000Z',
        endsAt: '2030-01-07T08:00:00.000Z',
        newClient: { name: 'Olga', phone: '+79991234567' },
      })
      .expect(201);
  });

  it('has no client config', async () => {
    await http().get('/public/paddle').expect(404);
  });
});
