import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  Optional,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RequestWithContext } from '../http/request-context.middleware';
import { toProblemDetails } from '../errors/problem-details';
import { sanitizeLogPath } from '../observability/redaction';
import { StructuredLoggerService } from '../observability/structured-logger.service';

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(@Optional() private readonly logger?: StructuredLoggerService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & RequestWithContext>();
    const response = context.getResponse<Response>();
    if (response.headersSent || response.writableEnded) {
      return;
    }
    const problem = toProblemDetails(
      exception,
      request.path || '/',
      request.requestId,
    );

    if (problem.status >= 500) {
      const errorDetail =
        exception instanceof Error
          ? { name: exception.name, message: exception.message }
          : { value: String(exception) };
      this.logger?.logEvent(
        'error',
        'http_unhandled_server_error',
        {
          statusCode: problem.status,
          method: request.method.toUpperCase(),
          path: sanitizeLogPath(request.path || '/'),
          ...(problem.code ? { code: problem.code } : {}),
          error: errorDetail,
        },
        ProblemDetailsFilter.name,
      );
    }

    response
      .status(problem.status)
      .setHeader('Cache-Control', 'no-store')
      .type('application/problem+json')
      .json(problem);
  }
}
