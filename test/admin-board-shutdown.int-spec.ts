import { createServer } from 'node:net';

import { createTestApp } from './test-app.js';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Its own file and app: the app is closed inside the test, and the config reads ADMIN_PORT once per file.
describe('Bull Board on shutdown', () => {
  afterAll(() => {
    delete process.env.ADMIN_PORT;
  });

  it('frees the admin port', async () => {
    const port = await freePort();
    process.env.ADMIN_PORT = String(port);
    const app = await createTestApp();
    const url = `http://127.0.0.1:${port}/admin/queues/api/queues`;
    expect((await fetch(url)).status).toBe(200);

    await app.close();

    await expect(fetch(url)).rejects.toThrow();
  });
});
