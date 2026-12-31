import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { AccountModule } from '../identity/account/account.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { OrganizationsController } from './controllers/organizations.controller';
import { ScimController } from './controllers/scim.controller';
import { SsoController } from './controllers/sso.controller';
import {
  OptionalApiKeyOrPublicGuard,
  SessionOrApiKeyGuard,
} from './guards/api-key-auth.guard';
import { OrganizationsRepository } from './repositories/organizations.repository';
import { OrganizationsService } from './services/organizations.service';
import { ScimService } from './services/scim.service';
import { SsoService } from './services/sso.service';

@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AccountModule,
    AuthenticationModule,
  ],
  controllers: [OrganizationsController, SsoController, ScimController],
  providers: [
    OrganizationsRepository,
    OrganizationsService,
    SsoService,
    ScimService,
    SessionOrApiKeyGuard,
    OptionalApiKeyOrPublicGuard,
  ],
  exports: [
    OrganizationsRepository,
    OrganizationsService,
    SsoService,
    ScimService,
    SessionOrApiKeyGuard,
    OptionalApiKeyOrPublicGuard,
  ],
})
export class OrganizationsModule {}
