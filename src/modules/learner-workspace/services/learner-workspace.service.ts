import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import type {
  UpsertBookmarkDto,
  UpsertStudyNoteDto,
} from '../dto/learner-workspace.dto';
import {
  LearnerWorkspaceRepository,
  type BookmarkRecord,
  type LearnerDashboardProjectionRecord,
  type StudyNoteRecord,
} from '../repositories/learner-workspace.repository';

@Injectable()
export class LearnerWorkspaceService {
  constructor(
    @Inject(LearnerWorkspaceRepository)
    private readonly repository: LearnerWorkspaceRepository,
  ) {}

  getDashboard(accountId: string): Promise<LearnerDashboardProjectionRecord> {
    return this.repository.getDashboardProjection(accountId);
  }

  getActivityHeatmap(accountId: string, days = 365) {
    return this.repository.getActivityHeatmap(accountId, days);
  }

  listBookmarks(
    accountId: string,
    folderTag?: string,
  ): Promise<BookmarkRecord[]> {
    return this.repository.listBookmarks(accountId, folderTag);
  }

  upsertBookmark(
    accountId: string,
    input: UpsertBookmarkDto,
  ): Promise<BookmarkRecord> {
    return this.repository.upsertBookmark(accountId, input);
  }

  async deleteBookmark(
    accountId: string,
    filter: { id?: string; targetType?: string; targetSlug?: string },
  ): Promise<{ deleted: boolean }> {
    if (!filter.id && (!filter.targetType || !filter.targetSlug)) {
      throw new BadRequestException(
        'Provide either id or both targetType and targetSlug.',
      );
    }
    const deleted = await this.repository.deleteBookmark(accountId, filter);
    return { deleted };
  }

  listNotes(
    accountId: string,
    filter?: { targetType?: string; targetSlug?: string },
  ): Promise<StudyNoteRecord[]> {
    return this.repository.listNotes(accountId, filter);
  }

  async upsertNote(
    accountId: string,
    input: UpsertStudyNoteDto,
  ): Promise<StudyNoteRecord> {
    if (Buffer.byteLength(input.markdownBody, 'utf8') > 65_536) {
      throw new BadRequestException('Study note exceeds 64 KB limit.');
    }
    const result = await this.repository.upsertNote(accountId, input);
    if (result.conflict) {
      throw new StructuredProblemException(
        409,
        'note_version_conflict',
        `Study note was modified elsewhere (expected version ${input.expectedVersion}, current version ${result.currentVersion}).`,
      );
    }
    return result.note;
  }

  async deleteNote(
    accountId: string,
    filter: { id?: string; targetType?: string; targetSlug?: string },
  ): Promise<{ deleted: boolean }> {
    if (!filter.id && (!filter.targetType || !filter.targetSlug)) {
      throw new BadRequestException(
        'Provide either id or both targetType and targetSlug.',
      );
    }
    const deleted = await this.repository.deleteNote(accountId, filter);
    return { deleted };
  }
}
