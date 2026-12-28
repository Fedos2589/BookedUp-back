import { Logger } from '@nestjs/common';

import { PendingLetters } from './pending-letters.js';

describe('PendingLetters', () => {
  afterEach(() => vi.restoreAllMocks());

  it('holds the shutdown until the letters in flight are done', async () => {
    const letters = new PendingLetters();
    let resolve!: () => void;
    letters.add(new Promise<void>((done) => (resolve = done)), 'user-1', 'failed');
    let stopped = false;

    const stopping = letters.onModuleDestroy().then(() => (stopped = true));
    await new Promise((done) => setImmediate(done));
    const before = stopped;
    resolve();
    await stopping;

    expect(before).toBe(false);
    expect(stopped).toBe(true);
  });

  it('waits for a letter added while it was waiting', async () => {
    const letters = new PendingLetters();
    let first!: () => void;
    let second!: () => void;
    letters.add(new Promise<void>((done) => (first = done)), 'user-1', 'failed');
    let stopped = false;
    const stopping = letters.onModuleDestroy().then(() => (stopped = true));
    letters.add(new Promise<void>((done) => (second = done)), 'user-2', 'failed');

    first();
    await new Promise((done) => setImmediate(done));
    const before = stopped;
    second();
    await stopping;

    expect(before).toBe(false);
  });

  it('logs a failed letter with the user, and still shuts down', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const letters = new PendingLetters();
    const error = new Error('no answer');

    letters.add(Promise.reject(error), 'user-1', 'The letter failed');
    await letters.onModuleDestroy();

    expect(warn).toHaveBeenCalledWith({ err: error, userId: 'user-1' }, 'The letter failed');
  });
});
