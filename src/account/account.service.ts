import { EmailVerificationService, PasswordHasher } from '@nestjs/authentication';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { businessSelect } from '../business/business.schema.js';
import type { Env } from '../config/env.js';
import { Mailer } from '../mail/mailer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { violatedUniqueConstraint } from '../prisma/unique-violation.js';
import { emailChangedMail } from './email-changed-mail.js';
import { type Locale, localeSchema } from './locale.js';
import { PendingLetters } from './pending-letters.js';
import { toUser, userSelect } from './user.schema.js';
import type { Account, ChangeEmailInput } from './account.schema.js';

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
    private readonly config: ConfigService<Env, true>,
    private readonly emailVerification: EmailVerificationService,
    private readonly hasher: PasswordHasher,
    private readonly letters: PendingLetters,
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

  // The password is asked: whoever holds an open session must not move the account to their own address.
  async changeEmail(userId: string, { email, password }: ChangeEmailInput): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerifiedAt: true, locale: true, passwordLogin: { select: { passwordHash: true } } },
    });
    if (!user) throw new UnauthorizedException();
    // A 409, not a 401: the front takes a 401 for the end of the session.
    if (!(await this.hasher.verify(password, user.passwordLogin?.passwordHash))) throw conflict('password');
    if (email === user.email) return;

    let count: number;
    try {
      ({ count } = await this.prisma.user.updateMany({
        where: {
          id: userId,
          email: user.email,
          emailVerifiedAt: user.emailVerifiedAt,
          passwordLogin: { passwordHash: user.passwordLogin?.passwordHash },
        },
        data: { email, emailVerifiedAt: null },
      }));
    } catch (error) {
      if (violatedUniqueConstraint(error) === 'users_email_key') throw conflict('email');
      throw error;
    }
    // Something read above has changed meanwhile (a reset, a confirmation, another change): check it all again.
    if (count === 0) return await this.changeEmail(userId, { email, password });

    // Not awaited: the address has changed, whatever becomes of the letters.
    this.letters.add(this.emailVerification.send({ id: userId, email }), userId, 'The confirmation letter failed');
    // An unconfirmed old address may be somebody else's: nothing is written there.
    if (user.emailVerifiedAt !== null && this.mailer.isOn()) {
      this.letters.add(
        this.tellOldAddress(user.email, localeSchema.catch('en').parse(user.locale)),
        userId,
        'The notice about the changed email failed',
      );
    }
  }

  private async tellOldAddress(to: string, locale: Locale): Promise<void> {
    const result = await this.mailer.send({ to, ...emailChangedMail(locale) });
    if (result !== 'sent') throw new Error(`The notice may not have arrived: ${result}`);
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

const CONFLICT_MESSAGE = { email: 'This email is already registered', password: 'Wrong password' };

const conflict = (field: keyof typeof CONFLICT_MESSAGE) =>
  new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'conflict',
    message: CONFLICT_MESSAGE[field],
    field,
  });
