import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ObservabilityModule } from './common/observability/observability.module';
import { validateEnvironment } from './config/environment';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { ContentModule } from './modules/content/content.module';
import { IdentityModule } from './modules/identity/identity.module';

/**
 * Slim NestJS module for one-shot operator CLI scripts (platform authorization,
 * Git content import, content route preflight) so CLI commands do not initialize
 * Kafka consumers, outbox relays, or background execution reapers.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    ObservabilityModule,
    DatabaseModule,
    AuditModule,
    IdentityModule,
    ContentModule,
  ],
})
export class CliAppModule {}
