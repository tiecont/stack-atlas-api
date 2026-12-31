import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../../common/http/security/http-security.module';
import { DatabaseModule } from '../../../database/database.module';
import { AccountController } from './controllers/account.controller';
import { AccountRepository } from './repositories/account.repository';
import { AccountSettingsRepository } from './repositories/account-settings.repository';
import { AccountService } from './services/account.service';
import { AccountSettingsService } from './services/account-settings.service';
import { PasswordHasher } from './services/password-hasher.service';

@Module({
  imports: [DatabaseModule, HttpSecurityModule],
  controllers: [AccountController],
  providers: [
    AccountRepository,
    AccountSettingsRepository,
    AccountService,
    AccountSettingsService,
    PasswordHasher,
  ],
  exports: [AccountService, AccountSettingsService, PasswordHasher],
})
export class AccountModule {}
