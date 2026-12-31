import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { LearnerWorkspaceController } from './controllers/learner-workspace.controller';
import { LearnerWorkspaceRepository } from './repositories/learner-workspace.repository';
import { LearnerWorkspaceService } from './services/learner-workspace.service';

@Module({
  imports: [DatabaseModule, HttpSecurityModule, AuthenticationModule],
  controllers: [LearnerWorkspaceController],
  providers: [LearnerWorkspaceRepository, LearnerWorkspaceService],
  exports: [LearnerWorkspaceService],
})
export class LearnerWorkspaceModule {}
