import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { hours, Throttle } from '@nestjs/throttler';

import { openApi } from '../common/api-errors.js';
import { type Account, accountSchema } from './account.schema.js';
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
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: hours(1) } })
  @ApiNoContentResponse({ description: 'A new link is sent; nothing is sent if the address is already confirmed' })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: "Posted from another site's page" })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  resendVerification(@CurrentUser('id') userId: string): Promise<void> {
    return this.accounts.resendVerification(userId);
  }
}
