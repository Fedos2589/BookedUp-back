import { Module } from '@nestjs/common';

import { BillingModule } from '../billing/billing.module.js';
import { BusinessModule } from '../business/business.module.js';
import { ClientsModule } from '../clients/clients.module.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { ScheduleModule } from '../schedule/schedule.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';

@Module({
  imports: [BillingModule, BusinessModule, ClientsModule, IdempotencyModule, StaffModule, ScheduleModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
