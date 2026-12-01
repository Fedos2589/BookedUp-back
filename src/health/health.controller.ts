import { Public } from '@nestjs/authentication';
import { InjectQueue } from '@nestjs/bullmq';
import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import type { Queue } from 'bullmq';

import { openApi } from '../common/api-errors.js';
import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { healthSchema } from './health.schema.js';
import { DependencyHealthIndicator } from './dependency.health.js';

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly dependency: DependencyHealthIndicator,
    private readonly prisma: PrismaService,
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue,
  ) {}

  @Get()
  // Not terminus's own Swagger entry: it would replace the schemas below.
  @HealthCheck({ swaggerDocumentation: false })
  @ApiOkResponse({ description: 'The API, Postgres and Redis answer', schema: openApi(healthSchema) })
  @ApiServiceUnavailableResponse({ description: 'Postgres or Redis does not answer', schema: openApi(healthSchema) })
  check() {
    return this.health.check([
      () => this.dependency.check('database', () => this.prisma.$queryRaw`SELECT 1`),
      // BullMQ keeps its Redis client to itself; the count of waiting jobs is one cheap round trip to the same Redis.
      () => this.dependency.check('redis', () => this.queue.getWaitingCount()),
    ]);
  }
}
