import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module.js';
import { AccountService } from './account.service.js';
import { LocaleController } from './locale.controller.js';
import { LocaleCookie } from './locale.js';
import { PendingLetters } from './pending-letters.js';
import { SessionStarter } from './session-starter.js';
import { MeController } from './me.controller.js';

@Module({
  imports: [MailModule],
  controllers: [MeController, LocaleController],
  providers: [AccountService, LocaleCookie, PendingLetters, SessionStarter],
  exports: [AccountService, LocaleCookie, SessionStarter],
})
export class AccountModule {}
