import { Controller, Get, Param } from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { z } from 'zod';

import { MemberOfBusiness } from '../business/business.policy.js';
import { openApi } from '../common/api-errors.js';
import { type Billing, billingSchema } from './billing.schema.js';
import { BillingService } from './billing.service.js';

@ApiTags('billing')
@MemberOfBusiness()
@Controller('businesses/:businessId/billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @ApiOkResponse({
    description: 'What the business may do, its subscription and the plans',
    schema: openApi(billingSchema),
  })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: 'Not a member of this business, or no such business' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  describe(@Param('businessId', { schema: z.uuid() }) businessId: string): Promise<Billing> {
    return this.billing.describe(businessId, new Date());
  }
}
