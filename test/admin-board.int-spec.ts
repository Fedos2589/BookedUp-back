import type { INestApplication } from '@nestjs/common';
import { createServer } from 'node:net';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { createTestApp } from './test-app.js';

let app: INestApplication<App>;
let adminUrl: string;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

beforeAll(async () => {
  const port = await freePort();
  process.env.ADMIN_PORT = String(port);
  adminUrl = `http://127.0.0.1:${port}`;
  app = await createTestApp();
});

afterAll(async () => {
  await app.close();
  delete process.env.ADMIN_PORT;
});

describe('Bull Board', () => {
  it('lists the notifications queue on the admin port', async () => {
    const res = await fetch(`${adminUrl}/admin/queues/api/queues`);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { queues: { name: string }[] };
    expect(body.queues.map((q) => q.name)).toContain('notifications');
  });

  it('is not on the main port', async () => {
    const res = await request(app.getHttpServer()).get('/api/admin/queues');

    expect(res.status).toBe(404);
  });

  it('frees the admin port on shutdown', async () => {
    await app.close();

    await expect(fetch(`${adminUrl}/admin/queues/api/queues`)).rejects.toThrow();
  });
});
