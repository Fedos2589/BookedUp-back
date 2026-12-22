import { Module } from '@nestjs/common';

import { AppointmentsModule } from '../appointments/appointments.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { ClientSessionModule } from '../client-session/client-session.module.js';
import { ClientsModule } from '../clients/clients.module.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { ScheduleModule } from '../schedule/schedule.module.js';
import { PublicBookingController } from './public-booking.controller.js';
import { PublicBookingService } from './public-booking.service.js';

@Module({
  imports: [
    AppointmentsModule,
    BillingModule,
    ClientSessionModule,
    ClientsModule,
    IdempotencyModule,
    NotificationsModule,
    ScheduleModule,
  ],
  controllers: [PublicBookingController],
  providers: [PublicBookingService],
})
export class PublicBookingModule {}
