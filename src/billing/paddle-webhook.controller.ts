import { Public } from '@nestjs/authentication';
import {
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';

import { InvalidWebhookSignatureError, PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider.js';
import { PlanCatalog } from './plans.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

// Paddle calls this, not the front: no Swagger entry, no session. What proves the caller is the signature of the
// raw body, made with the notification destination's secret.
@ApiExcludeController()
@Public()
// Paddle sends from a few addresses and the signature already vouches for them.
@SkipThrottle()
@Controller('paddle')
export class PaddleWebhookController {
  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
    private readonly plans: PlanCatalog,
    private readonly subscriptions: SubscriptionSyncService,
  ) {}

  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Headers('paddle-signature') signature: string | undefined,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<void> {
    if (!this.plans.isOn()) throw new NotFoundException();
    const event = await this.payments
      .parseWebhook(req.rawBody?.toString('utf8') ?? '', signature ?? '')
      .catch((error: unknown) => {
        if (error instanceof InvalidWebhookSignatureError) throw new UnauthorizedException();
        throw error;
      });
    if (event) await this.subscriptions.apply(event);
  }
}
