import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { toProblemDetails } from '../../../src/common/errors/problem-details';

describe('toProblemDetails', () => {
  it('returns a client error without reflecting untrusted exception text', () => {
    expect(
      toProblemDetails(
        new BadRequestException('token=should-not-leak'),
        '/api/v1/items',
      ),
    ).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      instance: '/api/v1/items',
    });
  });

  it('does not expose internal exception messages for server errors', () => {
    expect(
      toProblemDetails(new Error('database password leaked'), '/api/v1/items'),
    ).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      instance: '/api/v1/items',
    });
  });

  it('returns structured errors array for ValidationPipe BadRequestException arrays', () => {
    expect(
      toProblemDetails(
        new BadRequestException({
          statusCode: 400,
          message: [
            'email must be an email',
            'password must be longer than or equal to 12 characters',
          ],
          error: 'Bad Request',
        }),
        '/api/v1/account',
        'req-400',
      ),
    ).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'One or more request fields failed validation.',
      instance: '/api/v1/account',
      requestId: 'req-400',
      errors: [
        { field: 'email', message: 'email must be an email' },
        {
          field: 'password',
          message: 'password must be longer than or equal to 12 characters',
        },
      ],
    });
  });
});
