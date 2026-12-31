import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { API_PREFIX } from './common/http/http.constants';
import { requestContextMiddleware } from './common/http/request-context.middleware';
import { configureSessionCookieName } from './common/observability/redaction';
import { StructuredLoggerService } from './common/observability/structured-logger.service';
import { ProblemDetailsDto } from './common/openapi/problem-details.dto';
import { getApplicationConfig } from './config/application-config';

export { API_PREFIX } from './common/http/http.constants';

export const OPENAPI_VERSION = '1.0.0';

function securityHeadersMiddleware(
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
}

export function configureHttp(app: INestApplication): void {
  const config = getApplicationConfig(app.get(ConfigService));
  configureSessionCookieName(config.session.cookieName);

  const expressApp = app.getHttpAdapter().getInstance() as express.Express;
  if (
    typeof expressApp?.set === 'function' &&
    config.http.trustProxy !== undefined &&
    config.http.trustProxy !== false
  ) {
    expressApp.set('trust proxy', config.http.trustProxy);
  }

  app.use(
    express.json({
      limit: '1536kb',
      type: ['application/json', 'application/scim+json'],
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(
    `/${API_PREFIX}/auth/sso`,
    express.urlencoded({ extended: false, limit: '256kb' }),
  );
  app.use(securityHeadersMiddleware);
  app.use(requestContextMiddleware);
  app.setGlobalPrefix(API_PREFIX);

  let structuredLogger: StructuredLoggerService | undefined;
  try {
    structuredLogger = app.get(StructuredLoggerService, { strict: false });
  } catch {
    structuredLogger = undefined;
  }
  app.useGlobalFilters(new ProblemDetailsFilter(structuredLogger));
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  if (config.http.corsOrigins.length > 0) {
    app.enableCors({ origin: config.http.corsOrigins, credentials: true });
  }

  const shouldExposeDocs =
    config.http.openApiDocsEnabled ?? config.environment !== 'production';
  if (shouldExposeDocs) {
    const openApiConfig = new DocumentBuilder()
      .setTitle('Stack Atlas API')
      .setDescription('Business and control-plane API for Stack Atlas.')
      .setVersion(OPENAPI_VERSION)
      .addCookieAuth(
        'sessionCookie',
        { type: 'apiKey', in: 'cookie', name: config.session.cookieName },
        'sessionCookie',
      )
      .addApiKey(
        { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
        'orgApiKey',
      )
      .build();
    const document = SwaggerModule.createDocument(app, openApiConfig, {
      extraModels: [ProblemDetailsDto],
    });
    SwaggerModule.setup('docs', app, document, {
      jsonDocumentUrl: 'docs-json',
    });
  }
}
