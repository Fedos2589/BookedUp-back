import { EmailVerificationService } from '@nestjs/authentication';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { businessSelect } from '../business/business.schema.js';
import type { Env } from '../config/env.js';
import { Mailer } from '../mail/mailer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Locale } from './locale.js';
import { toUser, userSelect } from './user.schema.js';
import type { Account } from './account.schema.js';

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
    private readonly config: ConfigService<Env, true>,
    private readonly emailVerification: EmailVerificationService,
  ) {}

  // The account and the businesses it belongs to: what the front needs right after sign-in.
  async describe(userId: string): Promise<Account> {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        ...userSelect,
        emailVerifiedAt: true,
        memberships: {
          orderBy: { createdAt: 'asc' },
          select: { role: true, business: { select: businessSelect } },
        },
      },
    });
    // Deleted between the session check and here: the session is gone with it.
    if (!account) throw new UnauthorizedException();
    const { memberships, emailVerifiedAt, ...user } = account;
    return {
      user: toUser(user),
      businesses: memberships.map(({ role, business }) => ({ ...business, role })),
      confirmEmail: emailVerifiedAt === null && this.hasMail(),
    };
  }

  // Awaited, and a failure is thrown: a person told «sent» would wait for a letter that isn't coming.
  async resendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerifiedAt: true },
    });
    if (!user) throw new UnauthorizedException();
    if (user.emailVerifiedAt === null) await this.emailVerification.send(user);
  }

  // Outside production the link goes to the log without a mail key, so there is something to confirm with.
  private hasMail(): boolean {
    return this.mailer.isOn() || this.config.get('NODE_ENV', { infer: true }) !== 'production';
  }

  async setLocale(userId: string, locale: Locale): Promise<void> {
    // updateMany: a user deleted since the session check is nothing to update, not a 500 (P2025).
    await this.prisma.user.updateMany({ where: { id: userId }, data: { locale } });
  }
}
