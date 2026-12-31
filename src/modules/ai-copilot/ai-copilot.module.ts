import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { ExercisesModule } from '../execution/exercises/exercises.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AiCopilotController } from './controllers/ai-copilot.controller';
import { AiCopilotRepository } from './repositories/ai-copilot.repository';
import { AiCopilotService } from './services/ai-copilot.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AuthenticationModule,
    ExercisesModule,
    OrganizationsModule,
  ],
  controllers: [AiCopilotController],
  providers: [AiCopilotRepository, AiCopilotService],
  exports: [AiCopilotService],
})
export class AiCopilotModule {}
