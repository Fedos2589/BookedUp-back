import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { errorBody } from './all-exceptions.filter.js';

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('boom: secret table name', { code, clientVersion: '7.10.1' });

describe('errorBody', () => {
  it('gives a plain HttpException a code from its status and keeps the rest', () => {
    expect(errorBody(new NotFoundException())).toEqual({
      status: 404,
      body: { statusCode: 404, error: 'Not Found', message: 'Not Found', code: 'notFound' },
    });
  });

  it('keeps the validation message list and the code a service chose', () => {
    expect(errorBody(new BadRequestException(['date: In the past'])).body).toMatchObject({
      statusCode: 400,
      code: 'badRequest',
      message: ['date: In the past'],
    });
    const taken = new ConflictException({ statusCode: 409, error: 'Conflict', message: 'x', code: 'notFree' });
    expect(errorBody(taken).body).toEqual({ statusCode: 409, error: 'Conflict', message: 'x', code: 'notFree' });
  });

  it('keeps extra fields such as field and clientId', () => {
    const body = errorBody(new ConflictException({ message: 'm', field: 'email' })).body;
    expect(body).toMatchObject({ statusCode: 409, code: 'conflict', field: 'email' });
  });

  it('maps P2002 to 409 and P2025 to 404 without the database message', () => {
    expect(errorBody(prismaError('P2002'))).toEqual({
      status: 409,
      body: { statusCode: 409, error: 'Conflict', message: 'Already exists', code: 'conflict' },
    });
    expect(errorBody(prismaError('P2025'))).toEqual({
      status: 404,
      body: { statusCode: 404, error: 'Not Found', message: 'Not Found', code: 'notFound' },
    });
  });

  it('turns anything else into a 500 that does not leak the message', () => {
    for (const error of [new Error('password=hunter2'), prismaError('P2010'), 'text']) {
      expect(errorBody(error)).toEqual({
        status: 500,
        body: { statusCode: 500, error: 'Internal Server Error', message: 'Internal server error', code: 'internal' },
      });
    }
  });

  it('gives a plain 503 its own code', () => {
    expect(errorBody(new ServiceUnavailableException()).body).toMatchObject({
      statusCode: 503,
      code: 'serviceUnavailable',
    });
  });

  it('hands the answer of /health through as terminus built it', () => {
    const health = {
      status: 'error',
      info: {},
      error: { redis: { status: 'down' } },
      details: { redis: { status: 'down' } },
    };
    expect(errorBody(new ServiceUnavailableException(health))).toEqual({ status: 503, body: health });
  });
});
