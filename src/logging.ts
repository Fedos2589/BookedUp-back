import { randomUUID } from 'node:crypto';

import type { Options } from 'pino-http';
import { stdSerializers } from 'pino-http';

import type { Env } from './config/env.js';

// pino-http logs every request header, the URL and the response's Set-Cookie, so left alone a live `__Host-*`
// session id, the Telegram webhook secret and the bearer tokens in paths would land in `docker logs`.

// Only these request headers are logged: a new secret header added later stays out of the log by default.
const LOGGED_HEADERS = new Set([
  'host',
  'origin',
  'referer',
  'user-agent',
  'accept-language',
  'content-type',
  'content-length',
  'x-forwarded-for',
  'x-forwarded-proto',
]);

// These paths carry a token that is a key by itself (booking management link, invitation link). The database keeps
// only its hash, so the log must not keep it either.
const TOKEN_IN_PATH = /^\/(invitations|public\/bookings)\/[^/?]+/;

type SerializedRequest = ReturnType<typeof stdSerializers.req>;

function serializeRequest(req: Parameters<typeof stdSerializers.req>[0]): SerializedRequest {
  const logged = stdSerializers.req(req);
  logged.url = logged.url.replace(TOKEN_IN_PATH, '/$1/[redacted]');
  logged.headers = Object.fromEntries(Object.entries(logged.headers).filter(([name]) => LOGGED_HEADERS.has(name)));
  // The page of a link (invitation, booking management, password reset, email confirmation) has its token in the path
  // or the query: only the origin of the referer is logged.
  const { referer } = logged.headers;
  if (referer !== undefined) logged.headers.referer = URL.canParse(referer) ? new URL(referer).origin : '[redacted]';
  return logged;
}

// The caller's X-Request-Id, if it is short and plain (it lands in every log line, so no spaces or control
// characters); otherwise a new UUID. Echoed in the response, so a user can quote it and we find the lines.
const SAFE_REQUEST_ID = /^[\w.:-]{1,100}$/;

const genReqId: NonNullable<Options['genReqId']> = (req, res) => {
  const sent = req.headers['x-request-id'];
  const id = typeof sent === 'string' && SAFE_REQUEST_ID.test(sent) ? sent : randomUUID();
  res.setHeader('X-Request-Id', id);
  return id;
};

export function loggerOptions(env: Env['NODE_ENV']): Options {
  return {
    genReqId,
    serializers: { req: serializeRequest },
    redact: { paths: ['res.headers["set-cookie"]'], censor: '[redacted]' },
    ...(env === 'development'
      ? { transport: { target: 'pino-pretty' } }
      : // Tests keep warnings and errors: an unexpected 500 shows its stack, not just the status.
        { level: env === 'test' ? 'warn' : 'info' }),
  };
}
