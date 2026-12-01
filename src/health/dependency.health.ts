import { Injectable, Logger } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';

// How long a dependency may take to answer before it counts as down: deploy.sh and the load balancer wait for this.
export const CHECK_TIMEOUT_MS = 1500;

// Up if `probe` resolves in time, down if it throws or hangs (a Redis that is gone makes commands wait, not fail).
// Not terminus's PrismaHealthIndicator: it asks the database for a MongoDB command first.
@Injectable()
export class DependencyHealthIndicator {
  private readonly logger = new Logger(DependencyHealthIndicator.name);

  constructor(private readonly indicators: HealthIndicatorService) {}

  async check(key: string, probe: () => Promise<unknown>, timeoutMs = CHECK_TIMEOUT_MS) {
    const session = this.indicators.check(key);
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
      });
      await Promise.race([probe(), timeout]);
      return session.up();
    } catch (error) {
      // The answer says only `down` (it is public); the reason is for the log.
      this.logger.warn({ err: error }, `${key} is down`);
      return session.down();
    } finally {
      clearTimeout(timer);
    }
  }
}
