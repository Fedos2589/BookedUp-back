import { Public } from '@nestjs/authentication';
import { Controller, Get, NotFoundException } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';

import { openApi } from '../common/api-errors.js';
import { type PublicPaddleConfig, publicPaddleConfigSchema } from './billing.schema.js';
import { BillingService } from './billing.service.js';
import { PlanCatalog } from './plans.js';

// For the front's /pay (Paddle's default payment link) and the landing's prices: no business, no session.
// Its own controller:
// @Public() on a method of BillingController would drop its @MemberOfBusiness().
@ApiTags('billing')
@Public()
@Controller('public/paddle')
export class PaddleConfigController {
  constructor(
    private readonly billing: BillingService,
    private readonly plans: PlanCatalog,
  ) {}

  @Get()
  @ApiOkResponse({
    description: 'What Paddle.js needs and the plans on sale',
    schema: openApi(publicPaddleConfigSchema),
  })
  @ApiNotFoundResponse({ description: 'Billing is off' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  get(): PublicPaddleConfig {
    const config = this.billing.paddleConfig();
    if (!config) throw new NotFoundException();
    return { ...config, plans: this.plans.list() };
  }
}
