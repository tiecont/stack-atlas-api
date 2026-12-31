import { forwardRef, Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AuditController } from './controllers/audit.controller';
import { AuditRepository } from './repositories/audit.repository';
import { AuditService } from './services/audit.service';

@Global()
@Module({
  imports: [
    DatabaseModule,
    AuthenticationModule,
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [AuditController],
  providers: [AuditRepository, AuditService],
  exports: [AuditService, AuditRepository],
})
export class AuditModule {}
