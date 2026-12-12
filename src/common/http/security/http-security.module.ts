import { Module } from '@nestjs/common';
import { OriginGuard } from './origin.guard';
import { RateLimitGuard } from './rate-limit.guard';
import { RateLimitService } from './rate-limit.service';

@Module({
  providers: [OriginGuard, RateLimitService, RateLimitGuard],
  exports: [OriginGuard, RateLimitService, RateLimitGuard],
})
export class HttpSecurityModule {}
