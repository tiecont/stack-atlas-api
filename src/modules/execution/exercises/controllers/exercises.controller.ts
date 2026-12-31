import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { StructuredProblemException } from '../../../../common/errors/problem-details';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import {
  OptionalApiKeyOrPublicGuard,
  RequireApiKeyScopes,
} from '../../../organizations/guards/api-key-auth.guard';
import {
  ExerciseListResponseDto,
  ListExercisesQueryDto,
} from '../dto/exercises.dto';
import { ExercisesService } from '../services/exercises.service';
import { ExerciseNotFoundError } from '../types/exercises.types';

@ApiTags('exercises')
@ApiExtraModels(ProblemDetailsDto, ExerciseListResponseDto)
@Controller('exercises')
@UseGuards(OptionalApiKeyOrPublicGuard)
@RequireApiKeyScopes('exercises:read')
export class ExercisesController {
  constructor(private readonly exercises: ExercisesService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({
    summary:
      'List server-authoritative coding exercises across Go, Python, JavaScript, and SQL',
  })
  @ApiOkResponse({ type: ExerciseListResponseDto })
  async list(@Query() query: ListExercisesQueryDto) {
    const items = await this.exercises.listPublicExercises(query);
    return {
      items,
      total: items.length,
    };
  }

  @Get(':exerciseId')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({
    summary:
      'Get exercise details and visible starter/test files (never hidden tests)',
  })
  @ApiOkResponse({ description: 'Public exercise definition' })
  @ApiNotFoundResponse(problemDetailsResponse(404, 'Exercise not found'))
  async get(@Param('exerciseId') exerciseId: string) {
    try {
      return await this.exercises.getPublicExercise(exerciseId);
    } catch (error) {
      if (error instanceof ExerciseNotFoundError) {
        throw new StructuredProblemException(
          404,
          'exercise_not_found',
          error.message,
        );
      }
      throw error;
    }
  }
}
