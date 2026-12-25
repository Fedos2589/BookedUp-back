import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticationRegistry } from '@nestjs/authentication';

import type { Env } from '../config/env.js';
import type { Mailer } from '../mail/mailer.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { EmailVerificationByMail } from './email-verification.handler.js';

const URL_WITH_TOKEN = `https://app.example.com/verify-email?token=${'A'.repeat(43)}`;

// Only what happens to the link on its way out is under test.
const handler = (nodeEnv: string, mailerOn: boolean, result = 'sent') => {
  const send = vi.fn().mockResolvedValue(result);
  const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ locale: 'en' }) } } as unknown as PrismaService;
  const mailer = { isOn: () => mailerOn, send } as unknown as Mailer;
  const config = new ConfigService({ NODE_ENV: nodeEnv }) as unknown as ConfigService<Env, true>;
  const registry = { registerHandler: vi.fn() } as unknown as AuthenticationRegistry;
  const link = { userId: 'user-1', email: 'anna@example.com', url: URL_WITH_TOKEN, expiresAt: new Date() };
  return { send, link, handler: new EmailVerificationByMail(prisma, mailer, config, registry) };
};

describe('EmailVerificationByMail without a mail key', () => {
  afterEach(() => vi.restoreAllMocks());

  it('in production fails, and never logs the link', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { handler: verifications, send, link } = handler('production', false);

    const error = await verifications.send(link).catch((e: unknown) => e as Error);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/verify-email|anna@/);
    expect(log).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('outside production logs the link, so a developer can confirm locally', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { handler: verifications, send, link } = handler('development', false);

    await verifications.send(link);

    expect(JSON.stringify(log.mock.calls)).toContain(URL_WITH_TOKEN);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('EmailVerificationByMail with a mail key', () => {
  it('resolves when the letter went', async () => {
    const { handler: verifications, send, link } = handler('production', true);

    await verifications.send(link);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['unreachable', 'unknown'])('fails, without the link, when the send comes back %s', async (result) => {
    const { handler: verifications, link } = handler('production', true, result);

    const error = await verifications.send(link).catch((e: unknown) => e as Error);

    expect((error as Error).message).toContain(result);
    expect((error as Error).message).not.toMatch(/verify-email|anna@/);
  });
});
