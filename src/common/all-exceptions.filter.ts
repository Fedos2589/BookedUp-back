import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '../generated/prisma/client.js';

export interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  // What the front switches on. A service sets its own (`notFree`); otherwise one from the status.
  code: string;
  [extra: string]: unknown;
}

const BY_STATUS: Record<number, string> = {
  400: 'badRequest',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'notFound',
  409: 'conflict',
  422: 'unprocessable',
  429: 'tooManyRequests',
  502: 'badGateway',
  503: 'serviceUnavailable',
};

const titled = (status: number) =>
  (HttpStatus[status] ?? 'Error')
    .split('_')
    .map((w) => w[0] + w.slice(1).toLowerCase())
    .join(' ');

const body = (status: number, message: string | string[], rest: Record<string, unknown> = {}): ErrorBody => ({
  statusCode: status,
  error: titled(status),
  message,
  code: BY_STATUS[status] ?? (status >= 500 ? 'internal' : 'error'),
  ...rest,
});

const isHealthResult = (response: object): response is ErrorBody =>
  'status' in response && 'details' in response && 'info' in response;

// One body for every error: { statusCode, error, message, code, …what the service added (field, clientId) }.
// Pure, so the cases are tested without an HTTP server.
export function errorBody(exception: unknown): { status: number; body: ErrorBody } {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    if (typeof response === 'string') return { status, body: body(status, response) };
    // The answer of @nestjs/terminus (Postgres or Redis down) has its own, documented shape: not an error envelope.
    if (isHealthResult(response)) return { status, body: response };
    const { message, ...rest } = response as { message?: string | string[] };
    return { status, body: body(status, message ?? titled(status), rest) };
  }
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    // The same constraint a service did not catch by name: a conflict, not a crash.
    if (exception.code === 'P2002') return { status: 409, body: body(409, 'Already exists') };
    if (exception.code === 'P2025') return { status: 404, body: body(404, 'Not Found') };
  }
  return { status: 500, body: body(500, 'Internal server error') };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const { status, body } = errorBody(exception);
    // Only what errorBody turned into a 500 is a bug of ours; a 503 from /health or a P2002 made a 409 is not.
    // The real cause stays in the log (key `err`), never in the response.
    if (status === 500) this.logger.error({ err: exception }, 'Unhandled exception');
    const { httpAdapter } = this.httpAdapterHost;
    const response = host.switchToHttp().getResponse();
    if (httpAdapter.isHeadersSent(response)) return httpAdapter.end(response);
    httpAdapter.reply(response, body, status);
  }
}
