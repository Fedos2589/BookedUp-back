import { PasswordHasher } from '@nestjs/authentication';
import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MockInstance } from 'vitest';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { PendingLetters } from '../src/account/pending-letters.js';
import { Mailer } from '../src/mail/mailer.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ownerInput, sessionCookie, signUpOwner } from './helpers.js';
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
    const warn = vi.spyOn(Logger.prototype, 'warn');

    const email = await signUp();

    const { id } = await userOf(email);
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ userId: id }), 'The confirmation letter failed'),
    );
    warn.mockRestore();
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

// A new account, signed in, its sign-up letter already in the mock.
const signedUp = async () => {
  const body = ownerInput();
  const res = await http().post('/auth/sign-up').send(body).expect(201);
  await letterTo(body.email);
  return { ...body, cookie: sessionCookie(res)! };
};

const confirmEmailOf = async (cookie: string) =>
  ((await http().get('/me').set('Cookie', cookie).expect(200)).body as { confirmEmail: boolean }).confirmEmail;

const confirmFromLetter = (text: string) =>
  http()
    .post('/auth/email-verification/confirm')
    .send({ token: tokenIn(text) })
    .expect(204);

describe('GET /me', () => {
  it('asks to confirm until confirmed', async () => {
    const { cookie, email } = await signedUp();
    const before = await confirmEmailOf(cookie);

    await confirmFromLetter((await letterTo(email)).text);

    expect(before).toBe(true);
    expect(await confirmEmailOf(cookie)).toBe(false);
  });

  it('never asks in production without mail', async () => {
    const { cookie } = await signedUp();
    const config = app.get(ConfigService);
    const get = config.get.bind(config);
    const spy = vi
      .spyOn(config, 'get')
      .mockImplementation((key: string, options?: object) =>
        key === 'NODE_ENV' ? 'production' : get(key, options as never),
      );
    vi.spyOn(app.get(Mailer), 'isOn').mockReturnValueOnce(false);

    const asked = await confirmEmailOf(cookie);

    spy.mockRestore();
    expect(asked).toBe(false);
  });
});

describe('POST /me/email/verification', () => {
  const resend = (cookie?: string) => {
    const req = http().post('/me/email/verification');
    return cookie ? req.set('Cookie', cookie) : req;
  };

  it('resends the link', async () => {
    const { cookie, email } = await signedUp();

    await resend(cookie).expect(204);

    expect(lettersTo(email)).toHaveLength(2);
    await confirmFromLetter(lettersTo(email)[1]![0].text);
  });

  it('sends nothing to a confirmed address', async () => {
    const { cookie, email } = await signedUp();
    await confirmFromLetter((await letterTo(email)).text);

    await resend(cookie).expect(204);

    expect(lettersTo(email)).toHaveLength(1);
  });

  it('a failed resend is an error, not 204', async () => {
    const { cookie } = await signedUp();
    send.mockRejectedValueOnce(new Error('Email: no answer'));

    await resend(cookie).expect(500);
  });

  it.each(['unreachable', 'unknown'] as const)('a resend that comes back %s is an error, not 204', async (result) => {
    const { cookie } = await signedUp();
    send.mockResolvedValueOnce(result);

    await resend(cookie).expect(500);
  });

  it('is a 401 without a session', async () => {
    await resend().expect(401);
  });
});

describe('PUT /me/email', () => {
  const change = (cookie: string, email: string, password: string) =>
    http().put('/me/email').set('Cookie', cookie).send({ email, password });

  const signIn = (email: string, password: string) => http().post('/auth/sign-in').send({ email, password });

  // Letters are not awaited by the answer: wait for them all before saying one was not sent.
  const lettersSent = () => app.get(PendingLetters).onModuleDestroy();

  const confirmed = async () => {
    const account = await signedUp();
    await confirmFromLetter((await letterTo(account.email)).text);
    return account;
  };

  const newEmail = () => ownerInput().email;

  // Runs after the real password check and before the write: what a parallel request would slip in there.
  const meanwhile = (act: () => Promise<unknown>) => {
    const hasher = app.get(PasswordHasher);
    const verify = hasher.verify.bind(hasher);
    vi.spyOn(hasher, 'verify').mockImplementationOnce(async (password, hash) => {
      const matches = await verify(password, hash);
      await act();
      return matches;
    });
  };

  it('changes the address, unverifies it and mails the new one', async () => {
    const { cookie, email, password } = await confirmed();
    const next = newEmail();

    await change(cookie, next, password).expect(204);

    expect((await letterTo(next)).text).toContain('/verify-email?token=');
    expect((await userOf(next)).emailVerifiedAt).toBeNull();
    await signIn(next, password).expect(200);
    await signIn(email, password).expect(401);
  });

  it('the link sent to the old address verifies nothing', async () => {
    const { cookie, email, password } = await signedUp();
    const token = tokenIn((await letterTo(email)).text);
    const next = newEmail();

    await change(cookie, next, password).expect(204);
    await http().post('/auth/email-verification/confirm').send({ token }).expect(404);

    expect((await userOf(next)).emailVerifiedAt).toBeNull();
  });

  it('a wrong password changes nothing', async () => {
    const { cookie, email } = await signedUp();

    const res = await change(cookie, newEmail(), 'not the password').expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'password' });
    expect(await userOf(email)).toBeTruthy();
  });

  it('a password reset meanwhile refuses the change', async () => {
    const { cookie, email, password } = await signedUp();
    const { id } = await userOf(email);
    const passwordHash = await app.get(PasswordHasher).hash('the password set by the reset');
    meanwhile(() => prisma.passwordLogin.update({ where: { userId: id }, data: { passwordHash } }));

    const res = await change(cookie, newEmail(), password).expect(409);

    expect(res.body).toMatchObject({ field: 'password' });
    expect(await userOf(email)).toBeTruthy();
  });

  it('tells the old address confirmed meanwhile', async () => {
    const { cookie, email, password } = await signedUp();
    const letter = await letterTo(email);
    meanwhile(() => confirmFromLetter(letter.text));

    await change(cookie, newEmail(), password).expect(204);
    await lettersSent();

    expect(lettersTo(email)).toHaveLength(2);
  });

  it('writes the notice in the account’s language', async () => {
    const body = { ...ownerInput(), locale: 'ru' };
    const res = await http().post('/auth/sign-up').send(body).expect(201);
    await confirmFromLetter((await letterTo(body.email)).text);

    await change(sessionCookie(res)!, newEmail(), body.password).expect(204);
    await lettersSent();

    expect(lettersTo(body.email)[1]![0].text).toMatch(/[а-я]/i);
  });

  it('a taken address is 409', async () => {
    const taken = await signedUp();
    const { cookie, email, password } = await signedUp();

    const res = await change(cookie, `  ${taken.email.toUpperCase()} `, password).expect(409);

    expect(res.body).toMatchObject({ code: 'conflict', field: 'email' });
    expect(await userOf(email)).toBeTruthy();
  });

  it('the same address changes nothing', async () => {
    const { cookie, email, password } = await confirmed();

    await change(cookie, email.toUpperCase(), password).expect(204);
    await lettersSent();

    expect((await userOf(email)).emailVerifiedAt).not.toBeNull();
    expect(lettersTo(email)).toHaveLength(1);
  });

  it('tells the old address when it was confirmed', async () => {
    const { cookie, email, password } = await confirmed();
    const next = newEmail();

    await change(cookie, next, password).expect(204);
    await lettersSent();

    const notice = lettersTo(email)[1]![0];
    expect(notice.text).toContain('support@bookedup.live');
    expect(notice.text).not.toContain(next);
  });

  it('does not write to an old address that was never confirmed', async () => {
    const { cookie, email, password } = await signedUp();

    await change(cookie, newEmail(), password).expect(204);
    await lettersSent();

    expect(lettersTo(email)).toHaveLength(1);
  });

  it('a failed letter does not undo the change', async () => {
    const { cookie, password } = await confirmed();
    const next = newEmail();
    send.mockRejectedValueOnce(new Error('Email: no answer')).mockRejectedValueOnce(new Error('Email: no answer'));

    await change(cookie, next, password).expect(204);
    await lettersSent();

    expect(await userOf(next)).toBeTruthy();
  });

  it('is a 401 without a session', async () => {
    await http().put('/me/email').send({ email: newEmail(), password: 'whatever' }).expect(401);
  });
});
