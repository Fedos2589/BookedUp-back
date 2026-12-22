import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { z } from 'zod';

import { MayInBusiness, MemberOfBusiness } from '../business/business.policy.js';
import { openApi, validationErrorSchema } from '../common/api-errors.js';
import {
  type Billing,
  billingConflictSchema,
  billingSchema,
  type CheckoutInput,
  type CheckoutResult,
  checkoutResultSchema,
  checkoutSchema,
  type PortalResult,
  portalResultSchema,
} from './billing.schema.js';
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

  @Post('checkout')
  @MayInBusiness('manageBilling')
  @ApiCreatedResponse({ description: 'A Paddle transaction to pay', schema: openApi(checkoutResultSchema) })
  @ApiBadRequestResponse({ description: 'No such plan or interval', schema: openApi(validationErrorSchema) })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: 'Not the owner of this business, or no such business' })
  @ApiConflictResponse({ description: 'Already subscribed', schema: openApi(billingConflictSchema) })
  @ApiBadGatewayResponse({ description: 'The payment service failed; try again later' })
  @ApiServiceUnavailableResponse({ description: 'Billing is off' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  checkout(
    @Param('businessId', { schema: z.uuid() }) businessId: string,
    @Body({ schema: checkoutSchema }) body: CheckoutInput,
  ): Promise<CheckoutResult> {
    return this.billing.checkout(businessId, body);
  }

  @Put('plan')
  @HttpCode(204)
  @MayInBusiness('manageBilling')
  @ApiNoContentResponse({ description: 'Asked Paddle; the new plan shows once its webhook arrives' })
  @ApiBadRequestResponse({ description: 'No such plan or interval', schema: openApi(validationErrorSchema) })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: 'Not the owner of this business, or no such business' })
  @ApiConflictResponse({
    description:
      'No live subscription, a scheduled cancel, a failed or declined payment (fix it in the portal), or the trial still runs',
    schema: openApi(billingConflictSchema),
  })
  @ApiBadGatewayResponse({ description: 'The payment service failed; try again later' })
  @ApiServiceUnavailableResponse({ description: 'Billing is off' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  changePlan(
    @Param('businessId', { schema: z.uuid() }) businessId: string,
    @Body({ schema: checkoutSchema }) body: CheckoutInput,
  ): Promise<void> {
    return this.billing.changePlan(businessId, body);
  }

  @Post('portal')
  @MayInBusiness('manageBilling')
  @ApiCreatedResponse({ description: "A link to Paddle's customer portal", schema: openApi(portalResultSchema) })
  @ApiUnauthorizedResponse({ description: 'No live session' })
  @ApiForbiddenResponse({ description: 'Not the owner of this business, or no such business' })
  @ApiConflictResponse({ description: 'Nothing was ever bought', schema: openApi(billingConflictSchema) })
  @ApiBadGatewayResponse({ description: 'The payment service failed; try again later' })
  @ApiServiceUnavailableResponse({ description: 'Billing is off' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
  portal(@Param('businessId', { schema: z.uuid() }) businessId: string): Promise<PortalResult> {
    return this.billing.portal(businessId);
  }
}
