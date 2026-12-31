import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { SubmissionsModule } from '../execution/submissions/submissions.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { PlatformAuthorizationModule } from '../identity/platform-authorization/platform-authorization.module';
import { AdminOpsController } from './controllers/admin-ops.controller';
import { AdminOpsRepository } from './repositories/admin-ops.repository';
import { AdminOpsService } from './services/admin-ops.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AuthenticationModule,
    PlatformAuthorizationModule,
    SubmissionsModule,
  ],
  controllers: [AdminOpsController],
  providers: [AdminOpsRepository, AdminOpsService],
  exports: [AdminOpsService],
})
export class AdminOpsModule {}
