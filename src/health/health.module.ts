import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor.js';
import { HealthController } from './health.controller.js';
import { DependencyHealthIndicator } from './dependency.health.js';

@Module({
  imports: [TerminusModule, BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })],
  controllers: [HealthController],
  providers: [DependencyHealthIndicator],
})
export class HealthModule {}
