import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { ExecutionModule } from '../execution/execution.module';
import { HealthController } from './controllers/health.controller';
import { HealthService } from './services/health.service';

@Module({
  imports: [DatabaseModule, ExecutionModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
