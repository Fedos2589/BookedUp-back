import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';

import type { Env } from '../config/env.js';
import { PrismaClient } from '../generated/prisma/client.js';

// Connects lazily, on the first query: the app starts without the database.
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({ connectionString: config.get('DATABASE_URL', { infer: true }) }),
    });
  }

  // Not onModuleDestroy: those hooks run first, and @nestjs/authentication waits in its own for the password reset
  // requests in flight, which still need the connection.
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
