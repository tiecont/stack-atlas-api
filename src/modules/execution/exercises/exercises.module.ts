import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { OrganizationsModule } from '../../organizations/organizations.module';
import { ExercisesController } from './controllers/exercises.controller';
import { ExercisesRepository } from './repositories/exercises.repository';
import { ExercisesService } from './services/exercises.service';

@Module({
  imports: [DatabaseModule, OrganizationsModule],
  controllers: [ExercisesController],
  providers: [ExercisesRepository, ExercisesService],
  exports: [ExercisesService],
})
export class ExercisesModule {}
