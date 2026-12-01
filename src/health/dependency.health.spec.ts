import { HealthIndicatorService } from '@nestjs/terminus';

import { DependencyHealthIndicator } from './dependency.health.js';

const indicator = new DependencyHealthIndicator(new HealthIndicatorService());

describe('DependencyHealthIndicator', () => {
  it('is up when the probe answers', async () => {
    expect(await indicator.check('db', async () => 1)).toEqual({ db: { status: 'up' } });
  });

  it('is down when the probe throws', async () => {
    const down = await indicator.check('db', () => Promise.reject(new Error('connection refused')));
    expect(down).toEqual({ db: { status: 'down' } });
  });

  it('is down when the probe hangs past the timeout', async () => {
    const down = await indicator.check('redis', () => new Promise(() => undefined), 20);
    expect(down).toEqual({ redis: { status: 'down' } });
  });
});
