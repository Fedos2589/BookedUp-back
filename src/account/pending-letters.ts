import { Injectable, Logger, type OnApplicationShutdown, type OnModuleDestroy } from '@nestjs/common';

// Letters sent after the answer: nobody awaits them, so the shutdown does, or a deploy right after a sign-up would
// lose one without a line in the log.
@Injectable()
export class PendingLetters implements OnModuleDestroy, OnApplicationShutdown {
  private readonly logger = new Logger(PendingLetters.name);
  private readonly pending = new Set<Promise<unknown>>();

  add(letter: Promise<unknown>, userId: string, failure: string): void {
    const settled = letter
      .catch((error: unknown) => this.logger.warn({ err: error, userId }, failure))
      .finally(() => this.pending.delete(settled));
    this.pending.add(settled);
  }

  // Requests are still served while this waits, and their letters are waited for too.
  async onModuleDestroy() {
    await this.settled();
  }

  // The server is closed by now: the letters of its last requests. Prisma, in a global module, disconnects after this.
  async onApplicationShutdown() {
    await this.settled();
  }

  private async settled() {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }
}
