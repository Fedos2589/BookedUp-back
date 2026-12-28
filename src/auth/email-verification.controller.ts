import { EmailVerificationService, Public } from '@nestjs/authentication';
import { Body, Controller, HttpCode, NotFoundException, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { minutes, Throttle } from '@nestjs/throttler';

import { openApi, validationErrorSchema } from '../common/api-errors.js';
import {
  type EmailVerificationConfirm,
  emailVerificationConfirmSchema,
  verifyLinkInvalidSchema,
} from './email-verification.schema.js';

const verifyLinkInvalid = () =>
  new NotFoundException({
    statusCode: 404,
    error: 'Not Found',
    message: 'This link does not work: it is used, expired or wrong',
    code: 'verifyLinkInvalid',
  });

@ApiTags('auth')
@Public()
@Controller('auth')
export class EmailVerificationController {
  constructor(private readonly emailVerification: EmailVerificationService) {}

  // A POST from the page the letter links to: mail scanners open GET links and would use the token up.
  @Post('email-verification/confirm')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: minutes(15) } })
  @ApiNoContentResponse({ description: 'The address is confirmed' })
  @ApiBadRequestResponse({ description: 'The token is malformed', schema: openApi(validationErrorSchema) })
  @ApiNotFoundResponse({
    description: 'The link is unknown, expired, already used or for another address (verifyLinkInvalid)',
    schema: openApi(verifyLinkInvalidSchema),
  })
  @ApiForbiddenResponse({ description: "Posted from another site's page" })
  @ApiTooManyRequestsResponse({ description: 'Too many attempts from this address; try again later' })
  async confirm(@Body({ schema: emailVerificationConfirmSchema }) { token }: EmailVerificationConfirm): Promise<void> {
    if ((await this.emailVerification.verify(token)) === null) throw verifyLinkInvalid();
  }
}
