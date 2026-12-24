import { Module } from '@nestjs/common';

import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { PaddleConfigController } from './paddle-config.controller.js';
import { PaddleWebhookController } from './paddle-webhook.controller.js';
import { PaddleProvider } from './paddle.provider.js';
import { PAYMENT_PROVIDER } from './payment-provider.js';
import { PlanCatalog } from './plans.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

@Module({
  controllers: [BillingController, PaddleConfigController, PaddleWebhookController],
  providers: [
    PlanCatalog,
    { provide: PAYMENT_PROVIDER, useClass: PaddleProvider },
    SubscriptionSyncService,
    BillingService,
  ],
  // BillingService for the gates on bookings and masters.
  exports: [PlanCatalog, PAYMENT_PROVIDER, BillingService],
})
export class BillingModule {}
