import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpSecurityModule } from '../../common/http/security/http-security.module';
import { getApplicationConfig } from '../../config/application-config';
import { DatabaseModule } from '../../database/database.module';
import { SubmissionsModule } from '../execution/submissions/submissions.module';
import { AuthenticationModule } from '../identity/authentication/authentication.module';
import { createEmailTransportAdapter } from './adapters/email-transport.adapter';
import { NotificationsController } from './controllers/notifications.controller';
import { NotificationsRepository } from './repositories/notifications.repository';
import { OutboxRelayRepository } from './repositories/outbox-relay.repository';
import { DomainEventRelayService } from './services/domain-event-relay.service';
import { EmailOutboxRelayService } from './services/email-outbox-relay.service';
import { NotificationsService } from './services/notifications.service';
import { EMAIL_TRANSPORT_PORT } from './types/notifications.types';

@Global()
@Module({
  imports: [
    DatabaseModule,
    HttpSecurityModule,
    AuthenticationModule,
    SubmissionsModule,
  ],
  controllers: [NotificationsController],
  providers: [
    OutboxRelayRepository,
    NotificationsRepository,
    NotificationsService,
    {
      provide: EMAIL_TRANSPORT_PORT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const emailConfig = getApplicationConfig(configService).email ?? {
          provider: 'console' as const,
          from: 'noreply@stack-atlas.local',
        };
        return createEmailTransportAdapter(emailConfig);
      },
    },
    DomainEventRelayService,
    EmailOutboxRelayService,
  ],
  exports: [
    OutboxRelayRepository,
    NotificationsRepository,
    NotificationsService,
    DomainEventRelayService,
    EmailOutboxRelayService,
  ],
})
export class NotificationsModule {}
