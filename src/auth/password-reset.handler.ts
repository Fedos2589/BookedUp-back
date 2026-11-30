import {
  AuthenticationRegistry,
  PasswordResetHandler,
  type PasswordResetAccount,
  type PasswordResetLink,
} from '@nestjs/authentication';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { localeSchema } from '../account/locale.js';
import type { Env } from '../config/env.js';
import { Mailer } from '../mail/mailer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { passwordResetMail } from './password-reset-mail.js';

// What @nestjs/authentication's PasswordResetService asks of the app: find the account, send the link, store the new
// hash. The package keeps the tokens (PrismaEmailTokenStore), binds a link to the address and to the password it
// replaces, ends the user's sessions after a reset, and answers a request before it looks anything up.
@Injectable()
export class PasswordResetByMail extends PasswordResetHandler {
  private readonly logger = new Logger(PasswordResetByMail.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
    private readonly config: ConfigService<Env, true>,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('passwordReset', this);
  }

  async findUser(email: string): Promise<PasswordResetAccount | null> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, passwordLogin: { select: { passwordHash: true } } },
    });
    return user && { id: user.id, email: user.email, passwordHash: user.passwordLogin?.passwordHash ?? null };
  }

  async send({ userId, email, url }: PasswordResetLink): Promise<void> {
    if (this.mailer.isOn()) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
      const locale = localeSchema.catch('en').parse(user?.locale);
      const result = await this.mailer.send({ to: email, ...passwordResetMail(locale, url) });
      // `unreachable` and `unknown` are not errors, but nobody would learn why the letter didn't come.
      if (result !== 'sent') this.logger.warn({ result }, 'The password reset letter may not have arrived');
    } else if (this.config.get('NODE_ENV', { infer: true }) === 'production') {
      this.logger.warn('email is off: password reset letter not sent');
    } else {
      this.logger.log({ link: url }, 'password reset link');
    }
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.prisma.passwordLogin.upsert({
      where: { userId },
      create: { userId, passwordHash },
      update: { passwordHash },
    });
  }
}
