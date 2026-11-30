import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticationRegistry } from '@nestjs/authentication';

import type { Env } from '../config/env.js';
import type { Mailer } from '../mail/mailer.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { PasswordResetByMail } from './password-reset.handler.js';

const URL_WITH_TOKEN = `https://app.example.com/reset-password?token=${'A'.repeat(43)}`;

// Only what happens to the link on its way out is under test.
const handler = (nodeEnv: string, mailerOn: boolean, result = 'sent') => {
  const send = vi.fn().mockResolvedValue(result);
  const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ locale: 'en' }) } } as unknown as PrismaService;
  const mailer = { isOn: () => mailerOn, send } as unknown as Mailer;
  const config = new ConfigService({ NODE_ENV: nodeEnv }) as unknown as ConfigService<Env, true>;
  const registry = { registerHandler: vi.fn() } as unknown as AuthenticationRegistry;
  const link = { userId: 'user-1', email: 'anna@example.com', url: URL_WITH_TOKEN, expiresAt: new Date() };
  return { send, link, handler: new PasswordResetByMail(prisma, mailer, config, registry) };
};

// Everything the service says to any log level, as one string.
const logged = (...spies: { mock: { calls: unknown[][] } }[]) => JSON.stringify(spies.flatMap((s) => s.mock.calls));

describe('PasswordResetByMail without a mail key', () => {
  afterEach(() => vi.restoreAllMocks());

  it('in production logs a warning and never the link', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler: resets, send, link } = handler('production', false);

    await resets.send(link);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
    expect(logged(warn, log)).not.toMatch(/reset-password|https:\/\/app\.example\.com/);
    expect(send).not.toHaveBeenCalled();
  });

  it('outside production logs the link, so a developer can reset locally', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { handler: resets, send, link } = handler('development', false);

    await resets.send(link);

    expect(log).toHaveBeenCalledTimes(1);
    expect(logged(log)).toMatch(/https:\/\/app\.example\.com\/reset-password\?token=[A-Za-z0-9_-]{43}/);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('PasswordResetByMail with a mail key', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is quiet when the letter went', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler: resets, send, link } = handler('production', true);

    await resets.send(link);

    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['unreachable', 'unknown'])('warns, without the link, when the send comes back %s', async (result) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler: resets, link } = handler('production', true, result);

    await resets.send(link);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(logged(warn)).toContain(result);
    expect(logged(warn)).not.toMatch(/reset-password/);
  });
});
