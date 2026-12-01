import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Queue } from 'bullmq';
import express from 'express';
import type { Server } from 'node:http';

import type { Env } from '../config/env.js';
import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.processor.js';

const BASE_PATH = '/admin/queues';

// Bull Board on its own port, apart from the API: the network keeps it private (compose publishes the port on
// 127.0.0.1 of the host only, you look at it through an SSH tunnel), so no password and no bypass of the session
// guard and CSRF. The board has retry/clean buttons that change data: never put it on the main port.
@Injectable()
export class AdminBoardService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdminBoardService.name);
  private server?: Server;

  constructor(
    private readonly config: ConfigService<Env, true>,
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const port = this.config.get('ADMIN_PORT', { infer: true });
    const host = this.config.get('ADMIN_HOST', { infer: true });
    if (port === undefined) return;

    const adapter = new ExpressAdapter();
    adapter.setBasePath(BASE_PATH);
    createBullBoard({ queues: [new BullMQAdapter(this.queue)], serverAdapter: adapter });
    const admin = express().use(BASE_PATH, adapter.getRouter());

    this.server = await new Promise<Server>((resolve, reject) => {
      const server = admin
        .listen(port, host)
        .once('listening', () => resolve(server))
        .once('error', reject);
    });
    this.logger.log(`Bull Board on ${host}:${port}`);
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
