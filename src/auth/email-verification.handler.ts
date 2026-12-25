import { AuthenticationRegistry, EmailVerificationHandler, type EmailVerificationLink } from '@nestjs/authentication';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { localeSchema } from '../account/locale.js';
import type { Env } from '../config/env.js';
import { Mailer } from '../mail/mailer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { emailVerificationMail } from './email-verification-mail.js';

// What @nestjs/authentication's EmailVerificationService asks of the app: send the link, record the verified address.
// The package keeps the tokens (PrismaEmailTokenStore) and binds a link to the address it was sent to. Its password
// reset calls markVerified() too: that link reached the address.
@Injectable()
export class EmailVerificationByMail extends EmailVerificationHandler {
  private readonly logger = new Logger(EmailVerificationByMail.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
    private readonly config: ConfigService<Env, true>,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('emailVerification', this);
  }

  // Throws whenever no letter left, so a resend is not answered «sent»; sign-up only logs it (PendingLetters).
  async send({ userId, email, url }: EmailVerificationLink): Promise<void> {
    if (this.mailer.isOn()) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
      const locale = localeSchema.catch('en').parse(user?.locale);
      const result = await this.mailer.send({ to: email, ...emailVerificationMail(locale, url) });
      if (result !== 'sent') throw new Error(`The confirmation letter may not have arrived: ${result}`);
    } else if (this.config.get('NODE_ENV', { infer: true }) === 'production') {
      throw new Error('Email is off: confirmation letter not sent');
    } else {
      this.logger.log({ link: url }, 'email confirmation link');
    }
  }

  async markVerified(userId: string, email: string): Promise<boolean> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, email },
      data: { emailVerifiedAt: new Date() },
    });
    return count === 1;
  }
}
