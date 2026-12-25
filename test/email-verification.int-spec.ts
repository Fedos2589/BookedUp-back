import type { INestApplication } from '@nestjs/common';
import type { MockInstance } from 'vitest';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { Mailer } from '../src/mail/mailer.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ownerInput, signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

let app: INestApplication<App>;
let prisma: PrismaService;
let send: MockInstance<Mailer['send']>;

const http = () => request(app.getHttpServer());

const lettersTo = (email: string) => send.mock.calls.filter(([mail]) => mail.to === email);

// The letter is sent after the answer, not awaited.
const letterTo = async (email: string) => {
  await vi.waitFor(() => expect(lettersTo(email)).toHaveLength(1));
  return lettersTo(email)[0]![0];
};

const tokenIn = (text: string) => /\/verify-email\?token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(text)?.[1];

const signUp = async (locale?: 'en' | 'ru') => {
  const body = { ...ownerInput(), ...(locale ? { locale } : {}) };
  await http().post('/auth/sign-up').send(body).expect(201);
  return body.email;
};

const userOf = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });

beforeAll(async () => {
  app = await createTestApp();
  prisma = app.get(PrismaService);
  const mailer = app.get(Mailer);
  vi.spyOn(mailer, 'isOn').mockReturnValue(true);
  send = vi.spyOn(mailer, 'send').mockResolvedValue('sent');
});

afterAll(async () => {
  await app.close();
});

describe('the letter at sign-up', () => {
  it('sign-up mails a link in the account’s language', async () => {
    const email = await signUp('ru');

    const mail = await letterTo(email);

    expect(mail.text).toMatch(/https?:\/\/[^\s]+\/verify-email\?token=[A-Za-z0-9_-]{43}/);
    expect(mail.text).toMatch(/[а-я]/i);
    expect((await userOf(email)).emailVerifiedAt).toBeNull();
  });

  it('an invitation’s sign-up mails one too', async () => {
    const owner = await signUpOwner(app);
    const invited = await http()
      .post(`/businesses/${owner.business.id}/invitations`)
      .set('Cookie', owner.cookie)
      .send({ role: 'ADMIN' })
      .expect(201);
    const token = new URL(invited.body.link as string).pathname.split('/').pop()!;
    const { email, password, name } = ownerInput();

    await http().post(`/invitations/${token}/sign-up`).send({ email, password, name }).expect(201);

    expect((await letterTo(email)).text).toContain('/verify-email?token=');
  });

  it('sign-up answers 201 when the letter fails', async () => {
    send.mockRejectedValueOnce(new Error('Email: no answer'));

    const email = await signUp();

    await letterTo(email);
  });
});

describe('POST /auth/email-verification/confirm', () => {
  const confirm = (token: string) => http().post('/auth/email-verification/confirm').send({ token });

  it('verifies once', async () => {
    const email = await signUp();
    const token = tokenIn((await letterTo(email)).text)!;

    await confirm(token).expect(204);
    const verified = await userOf(email);
    const again = await confirm(token).expect(404);

    expect(verified.emailVerifiedAt).not.toBeNull();
    expect(again.body).toMatchObject({ code: 'verifyLinkInvalid' });
  });

  it('a malformed token is a 400', async () => {
    await confirm('short').expect(400);
  });
});
