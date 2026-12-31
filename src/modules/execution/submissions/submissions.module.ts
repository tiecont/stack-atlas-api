import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../../common/http/security/http-security.module';
import { RedisModule } from '../../../common/redis/redis.module';
import { DatabaseModule } from '../../../database/database.module';
import { BillingModule } from '../../billing/billing.module';
import { AuthenticationModule } from '../../identity/authentication/authentication.module';
import { PlatformAuthorizationModule } from '../../identity/platform-authorization/platform-authorization.module';
import { LearningModule } from '../../learning/learning.module';
import { OrganizationsModule } from '../../organizations/organizations.module';
import { ExercisesModule } from '../exercises/exercises.module';
import { PlaygroundController } from './controllers/playground.controller';
import { SubmissionsController } from './controllers/submissions.controller';
import { SubmissionsRepository } from './repositories/submissions.repository';
import { ExecutionKafkaService } from './services/execution-kafka.service';
import { SubmissionEventsService } from './services/submission-events.service';
import { SubmissionResultService } from './services/submission-result.service';
import { SubmissionsService } from './services/submissions.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    RedisModule,
    AuthenticationModule,
    PlatformAuthorizationModule,
    OrganizationsModule,
    ExercisesModule,
    LearningModule,
    BillingModule,
  ],
  controllers: [SubmissionsController, PlaygroundController],
  providers: [
    SubmissionsRepository,
    SubmissionEventsService,
    SubmissionsService,
    SubmissionResultService,
    ExecutionKafkaService,
  ],
  exports: [
    SubmissionsRepository,
    SubmissionEventsService,
    SubmissionsService,
    SubmissionResultService,
    ExecutionKafkaService,
  ],
})
export class SubmissionsModule {}
