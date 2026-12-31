import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { LearningController } from './controllers/learning.controller';
import { LearningRepository } from './repositories/learning.repository';
import { LearningService } from './services/learning.service';

@Module({
  imports: [DatabaseModule, HttpSecurityModule, AuthenticationModule],
  controllers: [LearningController],
  providers: [LearningRepository, LearningService],
  exports: [LearningService],
})
export class LearningModule {}
