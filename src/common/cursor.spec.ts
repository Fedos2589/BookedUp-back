import { cursorOf, cursorSchema } from './cursor.js';

describe('cursor', () => {
  it('gives back what was put in', () => {
    const position = { startsAt: new Date('2030-01-02T10:00:00.000Z'), id: '7c1f9c0e-4a63-4a77-9a39-0f6a5d1f2b11' };

    expect(cursorSchema.parse(cursorOf(position))).toEqual(position);
  });

  it('is opaque: url-safe, no JSON in sight', () => {
    expect(cursorOf({ startsAt: new Date(0), id: '7c1f9c0e-4a63-4a77-9a39-0f6a5d1f2b11' })).toMatch(/^[\w-]+$/);
  });

  // The id is a uuid column: anything else would get past us and fail in Postgres as a 500.
  it('rejects an id that is not a uuid', () => {
    const forged = Buffer.from(JSON.stringify({ startsAt: '2030-01-01T00:00:00Z', id: 'x' })).toString('base64url');

    expect(cursorSchema.safeParse(forged).success).toBe(false);
  });

  it.each(['', 'not a cursor', 'e30', Buffer.from('{"startsAt":"nope","id":"x"}').toString('base64url')])(
    'rejects %j',
    (bad) => {
      expect(cursorSchema.safeParse(bad).success).toBe(false);
    },
  );

  it('has an upper length', () => {
    expect(cursorSchema.safeParse('a'.repeat(1000)).success).toBe(false);
  });
});
