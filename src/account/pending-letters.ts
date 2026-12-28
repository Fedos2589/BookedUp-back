import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

// Letters sent after the answer: nobody awaits them, so the shutdown does, or a deploy right after a sign-up would
// lose one without a line in the log. Prisma disconnects later, in onApplicationShutdown.
@Injectable()
export class PendingLetters implements OnModuleDestroy {
  private readonly logger = new Logger(PendingLetters.name);
  private readonly pending = new Set<Promise<unknown>>();

  add(letter: Promise<unknown>, userId: string, failure: string): void {
    const settled = letter
      .catch((error: unknown) => this.logger.warn({ err: error, userId }, failure))
      .finally(() => this.pending.delete(settled));
    this.pending.add(settled);
  }

  async onModuleDestroy() {
    // Requests are still served while this waits, and their letters are waited for too.
    while (this.pending.size > 0) await Promise.all(this.pending);
  }
}
