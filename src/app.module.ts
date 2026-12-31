import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ObservabilityModule } from './common/observability/observability.module';
import { RedisModule } from './common/redis/redis.module';
import { validateEnvironment } from './config/environment';
import { HealthModule } from './modules/health/health.module';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { IdentityModule } from './modules/identity/identity.module';
import { ContentModule } from './modules/content/content.module';
import { LearningModule } from './modules/learning/learning.module';
import { BillingModule } from './modules/billing/billing.module';
import { ExecutionModule } from './modules/execution/execution.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { AiCopilotModule } from './modules/ai-copilot/ai-copilot.module';
import { CredentialsModule } from './modules/credentials/credentials.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { LearnerWorkspaceModule } from './modules/learner-workspace/learner-workspace.module';
import { AdminOpsModule } from './modules/admin-ops/admin-ops.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    ObservabilityModule,
    RedisModule,
    DatabaseModule,
    AuditModule,
    HealthModule,
    IdentityModule,
    ContentModule,
    LearningModule,
    BillingModule,
    ExecutionModule,
    OrganizationsModule,
    AiCopilotModule,
    CredentialsModule,
    NotificationsModule,
    LearnerWorkspaceModule,
    AdminOpsModule,
  ],
})
export class AppModule {}
