import { Module } from '@nestjs/common';
import { SubmissionsModule } from './submissions/submissions.module';

@Module({
  imports: [SubmissionsModule],
  exports: [SubmissionsModule],
})
export class ExecutionModule {}
