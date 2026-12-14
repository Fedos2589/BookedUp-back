import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { memberOf, signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;

beforeAll(async () => {
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
});

const http = () => request(app.getHttpServer());
const businessUrl = (businessId: string) => `/businesses/${businessId}`;
const put = (businessId: string, cookie: string, body: object) =>
  http()
    .put(`${businessUrl(businessId)}/contacts`)
    .set('Cookie', cookie)
    .send(body);

interface Contacts {
  phone: string | null;
  telegram: string | null;
}
const contactsOf = async (businessId: string, cookie: string): Promise<Contacts> => {
  const { phone, telegram } = (await http().get(businessUrl(businessId)).set('Cookie', cookie).expect(200))
    .body as Contacts;
  return { phone, telegram };
};

describe('business contacts', () => {
  it('start empty', async () => {
    const owner = await signUpOwner(app);

    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual({ phone: null, telegram: null });
  });

  it('are set by the owner and read by GET and GET /me', async () => {
    const owner = await signUpOwner(app);
    const body = { phone: '+79161234567', telegram: 'my_studio' };

    const res = await put(owner.business.id, owner.cookie, body).expect(200);

    expect(res.body).toMatchObject({ id: owner.business.id, role: 'OWNER', ...body });
    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual(body);
    const me = (await http().get('/me').set('Cookie', owner.cookie).expect(200)).body as {
      businesses: (Contacts & { id: string })[];
    };
    expect(me.businesses.find((b) => b.id === owner.business.id)).toMatchObject(body);
  });

  it('are cleared with null', async () => {
    const owner = await signUpOwner(app);
    await put(owner.business.id, owner.cookie, { phone: '+79161234567', telegram: 'my_studio' }).expect(200);

    await put(owner.business.id, owner.cookie, { phone: null, telegram: null }).expect(200);

    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual({ phone: null, telegram: null });
  });

  it('are set by an admin, not by a master', async () => {
    const owner = await signUpOwner(app);
    const admin = await memberOf(app, owner.business.id, 'ADMIN');
    const master = await memberOf(app, owner.business.id, 'MASTER');
    const body = { phone: '+79161234567', telegram: 'my_studio' };

    await put(owner.business.id, master.cookie, body).expect(403);
    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual({ phone: null, telegram: null });
    await put(owner.business.id, admin.cookie, body).expect(200);
    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual(body);
  });

  it.each([
    ['a short phone', { phone: '+7123', telegram: null }],
    ['a phone without +', { phone: '89161234567', telegram: null }],
    ['a username with @', { phone: null, telegram: '@name' }],
    ['a username ending with _', { phone: null, telegram: 'studio_' }],
    ['a too short username', { phone: null, telegram: 'abc' }],
    ['a username starting with a digit', { phone: null, telegram: '1name_x' }],
    ['a too long username', { phone: null, telegram: 'a'.repeat(33) }],
    ['a missing field', { phone: null }],
  ])('answer 400 to %s', async (_name, body) => {
    const owner = await signUpOwner(app);

    await put(owner.business.id, owner.cookie, body).expect(400);

    expect(await contactsOf(owner.business.id, owner.cookie)).toEqual({ phone: null, telegram: null });
  });
});
