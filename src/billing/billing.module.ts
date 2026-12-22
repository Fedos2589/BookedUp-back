import { Module } from '@nestjs/common';

import { PaddleWebhookController } from './paddle-webhook.controller.js';
import { PaddleProvider } from './paddle.provider.js';
import { PAYMENT_PROVIDER } from './payment-provider.js';
import { PlanCatalog } from './plans.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

@Module({
  controllers: [PaddleWebhookController],
  providers: [PlanCatalog, { provide: PAYMENT_PROVIDER, useClass: PaddleProvider }, SubscriptionSyncService],
  exports: [PlanCatalog, PAYMENT_PROVIDER],
})
export class BillingModule {}
