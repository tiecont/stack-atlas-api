import { Module } from '@nestjs/common';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { DatabaseModule } from '../../database/database.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { BillingController } from './controllers/billing.controller';
import { BillingRepository } from './repositories/billing.repository';
import { BillingService } from './services/billing.service';

@Module({
  imports: [DatabaseModule, HttpSecurityModule, AuthenticationModule],
  controllers: [BillingController],
  providers: [BillingRepository, BillingService],
  exports: [BillingService],
})
export class BillingModule {}
