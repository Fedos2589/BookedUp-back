import { createServer } from 'node:http';
import { Writable } from 'node:stream';

import { pinoHttp } from 'pino-http';
import request from 'supertest';

import { loggerOptions } from './logging.js';

type Environment = Parameters<typeof loggerOptions>[0];

// The same pino-http that nestjs-pino runs, with the options the app builds for `env`, on a bare server that
// sets a cookie. Returns the log lines of one request.
async function logsOfRequest(path: string, headers: Record<string, string> = {}, env: Environment = 'production') {
  let output = '';
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      output += chunk.toString();
      done();
    },
  });
  // Tests log at `warn`; the request lines are `info`.
  const logger = pinoHttp({ ...loggerOptions(env), level: 'info', transport: undefined }, destination);
  const server = createServer((req, res) => {
    logger(req, res);
    res.setHeader('Set-Cookie', '__Host-sid=new-session-id; HttpOnly');
    res.end('ok');
  });
  await request(server).get(path).set(headers).expect(200);
  return output;
}

describe('log redaction', () => {
  it.each<Environment>(['development', 'test', 'production'])(
    'keeps cookies and secret headers out in %s',
    async (env) => {
      const logs = await logsOfRequest(
        '/',
        {
          Cookie: '__Host-sid=live-session-id',
          Authorization: 'Bearer live-token',
          'X-Telegram-Bot-Api-Secret-Token': 'live-webhook-secret',
        },
        env,
      );

      for (const secret of ['live-session-id', 'new-session-id', 'live-token', 'live-webhook-secret']) {
        expect(logs).not.toContain(secret);
      }
    },
  );

  it('keeps a header nobody listed out of the log, and the ones that help debugging in', async () => {
    const logs = await logsOfRequest('/', { 'X-Some-New-Secret': 'live-new-secret', 'User-Agent': 'probe-agent' });

    expect(logs).not.toContain('live-new-secret');
    expect(logs).toContain('probe-agent');
  });

  it.each([
    'https://a.test/verify-email?token=LIVE-TOKEN',
    'https://a.test/invite/LIVE-TOKEN',
    'https://a.test/book/some-slug/manage/LIVE-TOKEN',
  ])('keeps only the origin of the referer: the page of a link has its token in %s', async (referer) => {
    const logs = await logsOfRequest('/me', { Referer: referer });

    expect(logs).not.toContain('LIVE-TOKEN');
    expect(logs).toContain('"referer":"https://a.test"');
  });

  it('drops a referer that is not an address', async () => {
    const logs = await logsOfRequest('/me', { Referer: 'LIVE-TOKEN' });

    expect(logs).not.toContain('LIVE-TOKEN');
  });

  it.each([
    ['/invitations/LIVE-INVITE-TOKEN/accept', '/invitations/[redacted]/accept'],
    ['/invitations/LIVE-INVITE-TOKEN', '/invitations/[redacted]'],
    ['/public/bookings/LIVE-MANAGE-TOKEN', '/public/bookings/[redacted]'],
    ['/public/bookings/LIVE-MANAGE-TOKEN/cancel?x=1', '/public/bookings/[redacted]/cancel?x=1'],
  ])('hides the token in %s', async (path, logged) => {
    const logs = await logsOfRequest(path);

    expect(logs).not.toMatch(/LIVE-[A-Z]+-TOKEN/);
    expect(logs).toContain(`"url":"${logged}"`);
  });

  it('keeps the id of an invitation a manager revokes: it is not a secret', async () => {
    const logs = await logsOfRequest('/businesses/b1/invitations/0198-an-invitation-id');

    expect(logs).toContain('"url":"/businesses/b1/invitations/0198-an-invitation-id"');
  });

  it('leaves the other paths as they are', async () => {
    const logs = await logsOfRequest('/public/businesses/some-slug/slots');

    expect(logs).toContain('"url":"/public/businesses/some-slug/slots"');
  });
});

describe('request id', () => {
  it('uses the X-Request-Id of the caller on the log line', async () => {
    const logs = await logsOfRequest('/', { 'X-Request-Id': 'abc-123' });

    expect(logs).toContain('"id":"abc-123"');
  });

  it('makes a UUID when there is none, or the one sent is not safe to log', async () => {
    for (const sent of [
      {} as Record<string, string>,
      { 'X-Request-Id': 'x'.repeat(200) },
      { 'X-Request-Id': 'bad id with spaces' },
    ]) {
      const logs = await logsOfRequest('/', sent);
      expect(logs).toMatch(/"id":"[0-9a-f-]{36}"/);
    }
  });

  it('answers with the same id in the X-Request-Id header', async () => {
    const response = await request(createRequestIdServer()).get('/').set('X-Request-Id', 'abc-123').expect(200);
    expect(response.headers['x-request-id']).toBe('abc-123');
    const generated = await request(createRequestIdServer()).get('/').expect(200);
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

function createRequestIdServer() {
  const logger = pinoHttp({ ...loggerOptions('production'), level: 'silent', transport: undefined });
  return createServer((req, res) => {
    logger(req, res);
    res.end('ok');
  });
}
