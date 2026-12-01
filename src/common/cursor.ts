import { z } from 'zod';

// Where a keyset page stops: the sort key of the last row and its id, to break ties. The client gets it as an
// opaque string and sends it back; we decode it once, at the edge, so a bad one is a 400 and not a 500.
const position = z.object({ startsAt: z.coerce.date(), id: z.string().min(1).max(64) });
export type CursorPosition = z.infer<typeof position>;

export const cursorOf = ({ startsAt, id }: CursorPosition): string =>
  Buffer.from(JSON.stringify({ startsAt: startsAt.toISOString(), id })).toString('base64url');

export const cursorSchema = z
  .string()
  .max(200)
  .transform((value, ctx) => {
    try {
      return position.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
      return z.NEVER;
    }
  });
