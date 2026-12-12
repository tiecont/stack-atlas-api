import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../../common/http/security/http-security.module';
import { DatabaseModule } from '../../../database/database.module';
import { AccountModule } from '../../identity/account/account.module';
import { AuthenticationModule } from '../../identity/authentication/authentication.module';
import { SessionModule } from '../../identity/session/session.module';
import { SubmissionsController } from './controllers/submissions.controller';
import { SubmissionsRepository } from './repositories/submissions.repository';
import { ExecutionKafkaService } from './services/execution-kafka.service';
import { SubmissionResultService } from './services/submission-result.service';
import { SubmissionsService } from './services/submissions.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AccountModule,
    SessionModule,
    AuthenticationModule,
  ],
  controllers: [SubmissionsController],
  providers: [
    SubmissionsRepository,
    SubmissionsService,
    SubmissionResultService,
    ExecutionKafkaService,
  ],
  exports: [SubmissionsService, SubmissionResultService],
})
export class SubmissionsModule {}
