import { Module } from '@nestjs/common';

import { AccountModule } from '../account/account.module.js';
import { MailModule } from '../mail/mail.module.js';
import { EmailVerificationController } from './email-verification.controller.js';
import { EmailVerificationByMail } from './email-verification.handler.js';
import { PasswordResetController } from './password-reset.controller.js';
import { PasswordResetByMail } from './password-reset.handler.js';
import { CredentialsService } from './credentials.service.js';
import { PrismaEmailTokenStore } from './prisma-email-token.store.js';
import { PrismaSessionStore } from './prisma-session.store.js';
import { SessionAuth } from './session-auth.provider.js';
import { SessionController } from './session.controller.js';
import { SignUpController } from './sign-up.controller.js';
import { SignUpService } from './sign-up.service.js';

// PasswordHasher, SignInService and the global guard come from AuthenticationModule
// (AppModule); the stores, the reset and verification handlers and the cookie provider register themselves with it.
@Module({
  imports: [AccountModule, MailModule],
  controllers: [SignUpController, SessionController, PasswordResetController, EmailVerificationController],
  providers: [
    PrismaSessionStore,
    PrismaEmailTokenStore,
    SessionAuth,
    CredentialsService,
    SignUpService,
    PasswordResetByMail,
    EmailVerificationByMail,
  ],
})
export class AuthModule {}
