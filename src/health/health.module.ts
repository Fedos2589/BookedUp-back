import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { NotificationsModule } from '../notifications/notifications.module.js';
import { HealthController } from './health.controller.js';
import { DependencyHealthIndicator } from './dependency.health.js';

@Module({
  imports: [TerminusModule, NotificationsModule],
  controllers: [HealthController],
  providers: [DependencyHealthIndicator],
})
export class HealthModule {}
