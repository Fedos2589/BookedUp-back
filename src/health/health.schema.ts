import { z } from 'zod';

const indicator = z.object({ status: z.enum(['up', 'down']) });

// What terminus answers: `error` lists only the dependencies that are down.
export const healthSchema = z.object({
  status: z.enum(['ok', 'error']),
  info: z.object({ database: indicator, redis: indicator }).partial(),
  error: z.object({ database: indicator, redis: indicator }).partial(),
  details: z.object({ database: indicator, redis: indicator }),
});
