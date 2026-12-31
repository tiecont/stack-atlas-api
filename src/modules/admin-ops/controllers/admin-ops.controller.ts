import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import { PLATFORM_PERMISSION } from '../../identity/platform-authorization/constants/platform-permissions';
import { PermissionGuard } from '../../identity/platform-authorization/guards/permission.guard';
import { RequirePermissions } from '../../identity/platform-authorization/guards/require-permissions';
import {
  DryRunExerciseDto,
  UpdateOrgPlanDto,
  UpdateUserStatusDto,
  UpsertAdminCheckpointDto,
  UpsertAdminExerciseDto,
  UpsertAdminPathDto,
} from '../dto/admin-ops.dto';
import { AdminOpsService } from '../services/admin-ops.service';

@ApiTags('admin-ops')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@UseGuards(SessionAuthGuard, PermissionGuard)
@Controller('admin')
export class AdminOpsController {
  constructor(
    @Inject(AdminOpsService)
    private readonly adminOps: AdminOpsService,
  ) {}

  // ======================== 1. USERS & ROLES ========================

  @Get('users')
  @RequirePermissions(PLATFORM_PERMISSION.USERS_READ)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Search and list platform user accounts with roles and status',
  })
  listUsers(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.adminOps.listUsers({
      search,
      status,
      limit: limit ? Number.parseInt(limit, 10) : undefined,
      offset: offset ? Number.parseInt(offset, 10) : undefined,
    });
  }

  @Patch('users/:userId/status')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.USERS_MANAGE_ROLES)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Activate or suspend a platform account (protects last active platform-admin)',
  })
  updateUserStatus(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() input: UpdateUserStatusDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.updateUserStatus(
      request.principal.accountId,
      userId,
      input,
    );
  }

  @Put('users/:userId/roles/:roleKey')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.USERS_MANAGE_ROLES)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Grant a platform RBAC role to a user account' })
  grantUserRole(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Param('roleKey') roleKey: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.grantUserRole(
      request.principal.accountId,
      userId,
      roleKey,
    );
  }

  @Delete('users/:userId/roles/:roleKey')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.USERS_MANAGE_ROLES)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Revoke a platform RBAC role (atomic last-platform-admin guard)',
  })
  revokeUserRole(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Param('roleKey') roleKey: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.revokeUserRole(
      request.principal.accountId,
      userId,
      roleKey,
    );
  }

  // ======================== 2. EXERCISES ========================

  @Get('exercises')
  @RequirePermissions(PLATFORM_PERMISSION.EXERCISES_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List all platform coding exercises (catalog + DB overrides)',
  })
  async listExercises() {
    const items = await this.adminOps.listExercises();
    return { items };
  }

  @Post('exercises')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXERCISES_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Create a custom coding exercise with visible and hidden tests',
  })
  createExercise(
    @Body() input: UpsertAdminExerciseDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    if (!input.exerciseId) {
      throw new BadRequestException('exerciseId is required.');
    }
    return this.adminOps.upsertExercise(
      request.principal.accountId,
      input.exerciseId,
      input,
    );
  }

  @Put('exercises/:exerciseId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXERCISES_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create or update an exercise definition by ID' })
  updateExercise(
    @Param('exerciseId') exerciseId: string,
    @Body() input: UpsertAdminExerciseDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.upsertExercise(
      request.principal.accountId,
      exerciseId,
      input,
    );
  }

  @Delete('exercises/:exerciseId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXERCISES_WRITE)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete a custom database exercise override' })
  deleteExercise(
    @Param('exerciseId') exerciseId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.deleteExercise(
      request.principal.accountId,
      exerciseId,
    );
  }

  @Post('exercises/:exerciseId/dry-run')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXERCISES_WRITE)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Trigger an admin sandbox scratchpad dry-run for an exercise',
  })
  dryRunExercise(
    @Param('exerciseId') exerciseId: string,
    @Body() input: DryRunExerciseDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.dryRunExercise(request.principal, exerciseId, input);
  }

  // ======================== 3. LEARNING PATHS ========================

  @Get('paths')
  @RequirePermissions(PLATFORM_PERMISSION.PATHS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List learning paths in the active catalog snapshot',
  })
  async listPaths() {
    const items = await this.adminOps.listPaths();
    return { items };
  }

  @Post('paths')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.PATHS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Create a learning path in a new immutable catalog snapshot',
  })
  createPath(
    @Body() input: UpsertAdminPathDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    if (!input.id) {
      throw new BadRequestException('id is required.');
    }
    return this.adminOps.upsertPath(
      request.principal.accountId,
      input.id,
      input,
    );
  }

  @Put('paths/:pathId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.PATHS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create or update a learning path by ID' })
  updatePath(
    @Param('pathId') pathId: string,
    @Body() input: UpsertAdminPathDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.upsertPath(request.principal.accountId, pathId, input);
  }

  @Delete('paths/:pathId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.PATHS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Delete a learning path from the active catalog snapshot',
  })
  deletePath(
    @Param('pathId') pathId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.deletePath(request.principal.accountId, pathId);
  }

  // ======================== 4. CHECKPOINTS ========================

  @Get('checkpoints')
  @RequirePermissions(PLATFORM_PERMISSION.CHECKPOINTS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List authored article checkpoints (git + CMS)' })
  async listCheckpoints(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const items = await this.adminOps.listCheckpoints({
      search,
      status,
      limit: limit ? Number.parseInt(limit, 10) : undefined,
    });
    return { items };
  }

  @Post('checkpoints')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.CHECKPOINTS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create a versioned CMS checkpoint for an article' })
  createCheckpoint(
    @Body() input: UpsertAdminCheckpointDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.createCheckpoint(request.principal.accountId, input);
  }

  @Put('checkpoints/:checkpointId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.CHECKPOINTS_WRITE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update a CMS checkpoint by UUID' })
  updateCheckpoint(
    @Param('checkpointId', new ParseUUIDPipe()) checkpointId: string,
    @Body() input: UpsertAdminCheckpointDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.updateCheckpoint(
      request.principal.accountId,
      checkpointId,
      input,
    );
  }

  @Delete('checkpoints/:checkpointId')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.CHECKPOINTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete a checkpoint by UUID' })
  deleteCheckpoint(
    @Param('checkpointId', new ParseUUIDPipe()) checkpointId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.deleteCheckpoint(
      request.principal.accountId,
      checkpointId,
    );
  }

  // ======================== 5. ORGANIZATIONS & PLANS ========================

  @Get('organizations')
  @RequirePermissions(PLATFORM_PERMISSION.ORGS_MANAGE_PLANS)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List all organizations with subscription tiers, seats, and usage',
  })
  listOrganizations(
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.adminOps.listOrganizations({
      search,
      limit: limit ? Number.parseInt(limit, 10) : undefined,
      offset: offset ? Number.parseInt(offset, 10) : undefined,
    });
  }

  @Patch('organizations/:orgId/plan')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.ORGS_MANAGE_PLANS)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Override organization plan tier, seat limit, and compute credit allocation',
  })
  updateOrganizationPlan(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: UpdateOrgPlanDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.updateOrganizationPlan(
      request.principal.accountId,
      orgId,
      input,
    );
  }

  // ======================== 6. EXECUTION QUEUE & DLQ OPS ========================

  @Get('execution/queue')
  @RequirePermissions(PLATFORM_PERMISSION.EXECUTION_OPS_READ)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Inspect execution submission queue, outbox backlogs, and recent runs',
  })
  getExecutionQueue() {
    return this.adminOps.getExecutionQueueSnapshot();
  }

  @Get('execution/dlq')
  @RequirePermissions(PLATFORM_PERMISSION.EXECUTION_OPS_READ)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List dead-lettered domain, email, and execution outbox events',
  })
  listDeadLetters(@Query('limit') limit?: string) {
    return this.adminOps.listDeadLetters(
      limit ? Number.parseInt(limit, 10) : 50,
    );
  }

  @Post('execution/dlq/:eventId/replay')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXECUTION_OPS_REPLAY)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Replay a dead-lettered domain, execution, or email outbox event',
  })
  replayDeadLetter(
    @Param('eventId', new ParseUUIDPipe()) eventId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.replayDeadLetter(request.principal.accountId, eventId);
  }

  @Post('execution/outbox/:eventId/retry')
  @UseGuards(OriginGuard)
  @RequirePermissions(PLATFORM_PERMISSION.EXECUTION_OPS_REPLAY)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Reset and retry a stalled outbox event by UUID' })
  retryOutbox(
    @Param('eventId', new ParseUUIDPipe()) eventId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.adminOps.replayDeadLetter(request.principal.accountId, eventId);
  }
}
