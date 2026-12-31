import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

const DEFAULT_OPENAPI_ENV = Object.freeze({
  NODE_ENV: 'development',
  DATABASE_URL:
    'postgresql://stack_atlas:openapi-export@127.0.0.1:5432/stack_atlas_openapi',
  DB_POOL_MAX: '2',
  CORS_ORIGINS: 'http://localhost:3001',
});

export function parseExportOpenApiArguments(arguments_) {
  let outFile;
  for (let index = 0; index < arguments_.length; index += 1) {
    const option = arguments_[index];
    const value = arguments_[index + 1];
    if (
      option !== '--out' ||
      !value ||
      value.startsWith('--') ||
      outFile !== undefined
    ) {
      throw new Error(usage());
    }
    outFile = path.resolve(value);
    index += 1;
  }
  return { outFile };
}

export async function generateOpenApiDocument() {
  const repositoryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..',
  );
  const distAppModulePath = path.join(repositoryRoot, 'dist/app.module.js');
  if (!existsSync(distAppModulePath)) {
    throw new Error(
      'Compiled dist/app.module.js not found. Run "npm run build" before exporting OpenAPI.',
    );
  }

  for (const [key, fallback] of Object.entries(DEFAULT_OPENAPI_ENV)) {
    process.env[key] ??= fallback;
  }
  // Never start Kafka consumers/relays or external Redis sockets during static OpenAPI export.
  process.env['KAFKA_BROKERS'] = '';
  process.env['REDIS_URL'] = '';
  process.env['OUTBOX_RELAY_ENABLED'] = 'false';

  const [
    { AppModule },
    { configureHttp },
    { ProblemDetailsDto },
    { getApplicationConfig },
  ] = await Promise.all([
    import('../../dist/app.module.js'),
    import('../../dist/app.config.js'),
    import('../../dist/common/openapi/problem-details.dto.js'),
    import('../../dist/config/application-config.js'),
  ]);

  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    configureHttp(app);
    const config = getApplicationConfig(app.get(ConfigService));
    const openApiConfig = new DocumentBuilder()
      .setTitle('Stack Atlas API')
      .setDescription('Business and control-plane API for Stack Atlas.')
      .setVersion('1.0.0')
      .addCookieAuth(
        'sessionCookie',
        { type: 'apiKey', in: 'cookie', name: config.session.cookieName },
        'sessionCookie',
      )
      .build();

    return SwaggerModule.createDocument(app, openApiConfig, {
      extraModels: [ProblemDetailsDto],
    });
  } finally {
    await app.close();
  }
}

function usage() {
  return ['Usage:', '  npm run openapi:export [-- --out <file-path>]'].join(
    '\n',
  );
}

async function run(arguments_) {
  const { outFile } = parseExportOpenApiArguments(arguments_);
  const document = await generateOpenApiDocument();
  const payload = `${JSON.stringify(document, null, 2)}\n`;
  if (outFile) {
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, payload, 'utf8');
    console.log(`OpenAPI document written to ${outFile}`);
  } else {
    process.stdout.write(payload);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  run(process.argv.slice(2)).catch((error) => {
    const message =
      error instanceof Error ? error.message : 'OpenAPI export failed.';
    console.error(message);
    process.exitCode = 1;
  });
}
