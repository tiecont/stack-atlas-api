import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { CredentialsController } from './controllers/credentials.controller';
import { CredentialsRepository } from './repositories/credentials.repository';
import { CredentialsService } from './services/credentials.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AuthenticationModule,
    OrganizationsModule,
  ],
  controllers: [CredentialsController],
  providers: [CredentialsRepository, CredentialsService],
  exports: [CredentialsService],
})
export class CredentialsModule {}
