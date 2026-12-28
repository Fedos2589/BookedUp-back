import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';

import { conflictErrorSchema, openApi, validationErrorSchema } from '../common/api-errors.js';
import { AccountLimitGuard } from './account-limit.guard.js';
import {
  type Account,
  accountSchema,
  CHANGE_EMAIL_CONFLICT_FIELDS,
  type ChangeEmailInput,
  changeEmailSchema,
} from './account.schema.js';
import { AccountService } from './account.service.js';

@ApiTags('account')
// Any signed-in user, about their own account.
@Can.Anyone()
@Controller('me')
export class MeController {
  constructor(private readonly accounts: AccountService) {}

  @Get()
  @ApiOkResponse({ description: 'The signed-in account and its businesses', schema: openApi(accountSchema) })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  me(@CurrentUser('id') userId: string): Promise<Account> {
    return this.accounts.describe(userId);
  }

  @Post('email/verification')
  @UseGuards(AccountLimitGuard)
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: hours(1) } })
  @ApiNoContentResponse({ description: 'A new link is sent; nothing is sent if the address is already confirmed' })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: "Posted from another site's page" })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  resendVerification(@CurrentUser('id') userId: string): Promise<void> {
    return this.accounts.resendVerification(userId);
  }

  @Put('email')
  @UseGuards(AccountLimitGuard)
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: minutes(15) } })
  @ApiNoContentResponse({
    description: 'The address is changed and unconfirmed, a link is sent to it; the same address changes nothing',
  })
  @ApiBadRequestResponse({ schema: openApi(validationErrorSchema) })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: "Sent from another site's page" })
  @ApiConflictResponse({
    description: 'The address is taken, or the password is wrong',
    schema: openApi(conflictErrorSchema(CHANGE_EMAIL_CONFLICT_FIELDS)),
  })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  changeEmail(
    @CurrentUser('id') userId: string,
    @Body({ schema: changeEmailSchema }) body: ChangeEmailInput,
  ): Promise<void> {
    return this.accounts.changeEmail(userId, body);
  }
}
