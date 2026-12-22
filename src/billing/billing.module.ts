import { Module } from '@nestjs/common';

import { PaddleProvider } from './paddle.provider.js';
import { PAYMENT_PROVIDER } from './payment-provider.js';
import { PlanCatalog } from './plans.js';

@Module({
  providers: [PlanCatalog, { provide: PAYMENT_PROVIDER, useClass: PaddleProvider }],
  exports: [PlanCatalog, PAYMENT_PROVIDER],
})
export class BillingModule {}
