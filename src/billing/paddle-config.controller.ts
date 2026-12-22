import { Public } from '@nestjs/authentication';
import { Controller, Get, NotFoundException } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';

import { openApi } from '../common/api-errors.js';
import { type PaddleConfig, paddleConfigSchema } from './billing.schema.js';
import { BillingService } from './billing.service.js';

// For the front's /pay (Paddle's default payment link), which has no business and no session. Its own controller:
// @Public() on a method of BillingController would drop its @MemberOfBusiness().
@ApiTags('billing')
@Public()
@Controller('public/paddle')
export class PaddleConfigController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @ApiOkResponse({ description: 'What Paddle.js needs', schema: openApi(paddleConfigSchema) })
  @ApiNotFoundResponse({ description: 'Billing is off' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  get(): PaddleConfig {
    const config = this.billing.paddleConfig();
    if (!config) throw new NotFoundException();
    return config;
  }
}
