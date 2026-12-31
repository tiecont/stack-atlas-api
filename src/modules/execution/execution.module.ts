import { Module } from '@nestjs/common';
import { ExercisesModule } from './exercises/exercises.module';
import { SubmissionsModule } from './submissions/submissions.module';

@Module({
  imports: [ExercisesModule, SubmissionsModule],
  exports: [ExercisesModule, SubmissionsModule],
})
export class ExecutionModule {}
