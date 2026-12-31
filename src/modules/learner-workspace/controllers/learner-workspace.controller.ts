import {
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
import {
  UpsertBookmarkDto,
  UpsertStudyNoteDto,
} from '../dto/learner-workspace.dto';
import { LearnerWorkspaceService } from '../services/learner-workspace.service';

@ApiTags('learner-workspace')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('learner')
export class LearnerWorkspaceController {
  constructor(
    @Inject(LearnerWorkspaceService)
    private readonly workspace: LearnerWorkspaceService,
  ) {}

  @Get('dashboard')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get personalized CQRS learner dashboard projection (RLS-scoped)',
  })
  getDashboard(@Req() request: Request & AuthenticatedRequest) {
    return this.workspace.getDashboard(request.principal.accountId);
  }

  @Get('activity-heatmap')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get 365-day learner activity heatmap and current/longest streak',
  })
  getActivityHeatmap(
    @Req() request: Request & AuthenticatedRequest,
    @Query('days') days?: string,
  ) {
    const parsed = days ? Number.parseInt(days, 10) : 365;
    return this.workspace.getActivityHeatmap(
      request.principal.accountId,
      Number.isFinite(parsed) ? parsed : 365,
    );
  }

  @Get('bookmarks')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List personal learner bookmarks (RLS-scoped)' })
  async listBookmarks(
    @Req() request: Request & AuthenticatedRequest,
    @Query('folderTag') folderTag?: string,
  ) {
    const items = await this.workspace.listBookmarks(
      request.principal.accountId,
      folderTag,
    );
    return { items };
  }

  @Put('bookmarks')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create or update a learner bookmark' })
  upsertBookmark(
    @Body() input: UpsertBookmarkDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.workspace.upsertBookmark(request.principal.accountId, input);
  }

  @Delete('bookmarks')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete a bookmark by id or targetType+targetSlug' })
  deleteBookmarkByQuery(
    @Req() request: Request & AuthenticatedRequest,
    @Query('id') id?: string,
    @Query('targetType') targetType?: string,
    @Query('targetSlug') targetSlug?: string,
  ) {
    return this.workspace.deleteBookmark(request.principal.accountId, {
      id,
      targetType,
      targetSlug,
    });
  }

  @Delete('bookmarks/:id')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete a bookmark by UUID' })
  deleteBookmarkById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.workspace.deleteBookmark(request.principal.accountId, { id });
  }

  @Get('notes')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List personal Markdown study notes (RLS-scoped)' })
  async listNotes(
    @Req() request: Request & AuthenticatedRequest,
    @Query('targetType') targetType?: string,
    @Query('targetSlug') targetSlug?: string,
  ) {
    const items = await this.workspace.listNotes(request.principal.accountId, {
      targetType,
      targetSlug,
    });
    return { items };
  }

  @Put('notes')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Create or update a Markdown study note with optimistic concurrency version check',
  })
  upsertNote(
    @Body() input: UpsertStudyNoteDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.workspace.upsertNote(request.principal.accountId, input);
  }

  @Delete('notes')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Delete a study note by id or targetType+targetSlug',
  })
  deleteNoteByQuery(
    @Req() request: Request & AuthenticatedRequest,
    @Query('id') id?: string,
    @Query('targetType') targetType?: string,
    @Query('targetSlug') targetSlug?: string,
  ) {
    return this.workspace.deleteNote(request.principal.accountId, {
      id,
      targetType,
      targetSlug,
    });
  }

  @Delete('notes/:id')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete a study note by UUID' })
  deleteNoteById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.workspace.deleteNote(request.principal.accountId, { id });
  }
}
