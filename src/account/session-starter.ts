import { EmailVerificationService, SignInService } from '@nestjs/authentication';
import { Injectable, Logger } from '@nestjs/common';
import type { Response } from 'express';

import { LocaleCookie } from './locale.js';
import { PendingLetters } from './pending-letters.js';
import type { User } from './user.schema.js';

// What follows creating an account: the language cookie, the confirmation letter and the sign-in. One place for all,
// so a new way to create an account cannot forget one of them.
@Injectable()
export class SessionStarter {
  private readonly logger = new Logger(SessionStarter.name);

  constructor(
    private readonly signInService: SignInService,
    private readonly localeCookie: LocaleCookie,
    private readonly emailVerification: EmailVerificationService,
    private readonly letters: PendingLetters,
  ) {}

  // The account is committed by now. If the session fails, a 500 would make the person retry
  // and meet "email already registered"; so the caller answers 201 without a session cookie, and
  // the front finds no session (GET /me 401) and sends them to sign in.
  async start(res: Response, user: User, failure: string): Promise<void> {
    this.localeCookie.set(res, user.locale);
    // Not awaited: the letter must neither delay nor fail the sign-up.
    this.letters.add(this.emailVerification.send(user), user.id, 'The confirmation letter failed');
    await this.signInService
      .signIn(user.id, { method: 'password' })
      .catch((error: unknown) => this.logger.warn({ err: error, userId: user.id }, failure));
  }
}
