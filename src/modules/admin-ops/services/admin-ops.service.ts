import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import { AuditService } from '../../audit/services/audit.service';
import { SubmissionsService } from '../../execution/submissions/services/submissions.service';
import type { AuthenticatedPrincipal } from '../../identity/authentication/types/authenticated-principal';
import { isPlatformRole } from '../../identity/platform-authorization/constants/platform-permissions';
import type {
  DryRunExerciseDto,
  UpdateOrgPlanDto,
  UpdateUserStatusDto,
  UpsertAdminCheckpointDto,
  UpsertAdminExerciseDto,
  UpsertAdminPathDto,
} from '../dto/admin-ops.dto';
import { AdminOpsRepository } from '../repositories/admin-ops.repository';

@Injectable()
export class AdminOpsService {
  constructor(
    @Inject(AdminOpsRepository)
    private readonly repository: AdminOpsRepository,
    @Optional()
    @Inject(SubmissionsService)
    private readonly submissions?: SubmissionsService,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService,
  ) {}

  listUsers(query: {
    search?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.repository.listUsers(query);
  }

  async updateUserStatus(
    actorAccountId: string,
    targetUserId: string,
    input: UpdateUserStatusDto,
  ) {
    const res = await this.repository.updateUserStatus(
      targetUserId,
      input.status,
    );
    if (!res.ok) {
      if (res.reason === 'last_platform_admin') {
        throw new StructuredProblemException(
          409,
          'last_platform_admin_protected',
          'Cannot suspend the last active platform-admin account.',
        );
      }
      throw new NotFoundException('User account not found.');
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.user_status_updated',
      resourceType: 'account',
      resourceId: targetUserId,
      outcome: 'succeeded',
      metadata: { status: input.status },
    });
    return res.user;
  }

  async grantUserRole(
    actorAccountId: string,
    targetUserId: string,
    roleKey: string,
  ) {
    if (!isPlatformRole(roleKey)) {
      throw new BadRequestException(`Unknown platform role '${roleKey}'.`);
    }
    const res = await this.repository.grantUserRole(targetUserId, roleKey);
    if (!res.ok) throw new NotFoundException('User account not found.');
    await this.audit?.record({
      actorAccountId,
      action: 'admin.user_role_granted',
      resourceType: 'account',
      resourceId: targetUserId,
      outcome: 'succeeded',
      metadata: { roleKey },
    });
    return { userId: targetUserId, platformRoles: res.roles };
  }

  async revokeUserRole(
    actorAccountId: string,
    targetUserId: string,
    roleKey: string,
  ) {
    if (!isPlatformRole(roleKey)) {
      throw new BadRequestException(`Unknown platform role '${roleKey}'.`);
    }
    const res = await this.repository.revokeUserRole(targetUserId, roleKey);
    if (!res.ok) {
      if (res.reason === 'last_platform_admin') {
        throw new StructuredProblemException(
          409,
          'last_platform_admin_protected',
          'Cannot revoke platform-admin from the last active platform-admin account.',
        );
      }
      throw new NotFoundException('User account not found.');
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.user_role_revoked',
      resourceType: 'account',
      resourceId: targetUserId,
      outcome: 'succeeded',
      metadata: { roleKey },
    });
    return { userId: targetUserId, platformRoles: res.roles };
  }

  listExercises() {
    return this.repository.listExercises();
  }

  async upsertExercise(
    actorAccountId: string,
    exerciseId: string,
    input: UpsertAdminExerciseDto,
  ) {
    const cleanId = exerciseId.trim();
    if (!/^[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/.test(cleanId)) {
      throw new BadRequestException('Invalid exerciseId format.');
    }
    const saved = await this.repository.upsertExercise(cleanId, input);
    await this.audit?.record({
      actorAccountId,
      action: 'admin.exercise_upserted',
      resourceType: 'exercise',
      resourceId: cleanId,
      outcome: 'succeeded',
      metadata: { runtime: saved.runtime, track: saved.track },
    });
    return saved;
  }

  async deleteExercise(actorAccountId: string, exerciseId: string) {
    const deleted = await this.repository.deleteExercise(exerciseId);
    if (!deleted) {
      throw new NotFoundException(
        'Custom database exercise not found (built-in catalog exercises cannot be deleted).',
      );
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.exercise_deleted',
      resourceType: 'exercise',
      resourceId: exerciseId,
      outcome: 'succeeded',
    });
    return { deleted: true, exerciseId };
  }

  async dryRunExercise(
    principal: AuthenticatedPrincipal,
    exerciseId: string,
    input: DryRunExerciseDto,
  ) {
    const exercise = await this.repository.findExerciseById(exerciseId);
    if (!exercise) {
      throw new NotFoundException(`Exercise '${exerciseId}' not found.`);
    }
    const sourceFiles =
      input.sourceFiles && input.sourceFiles.length > 0
        ? input.sourceFiles
        : [...exercise.starterFiles];

    if (!this.submissions) {
      return {
        queued: false,
        exerciseId: exercise.exerciseId,
        runtime: exercise.runtime,
        fileCount: sourceFiles.length,
        status: 'VALIDATED_OFFLINE',
      };
    }

    const result = await this.submissions.createScratchpadRun(
      {
        runtime: exercise.runtime,
        exerciseId: exercise.exerciseId,
        sourceFiles,
        stdin: input.stdin,
      },
      principal,
    );
    await this.audit?.record({
      actorAccountId: principal.accountId,
      actorSessionId: principal.sessionId,
      action: 'admin.exercise_dry_run',
      resourceType: 'exercise',
      resourceId: exercise.exerciseId,
      outcome: 'succeeded',
      metadata: { submissionId: result.submission.id },
    });
    return result.submission;
  }

  listPaths() {
    return this.repository.listPaths();
  }

  async upsertPath(
    actorAccountId: string,
    pathId: string,
    input: UpsertAdminPathDto,
  ) {
    const cleanId = pathId.trim();
    if (!/^[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/.test(cleanId)) {
      throw new BadRequestException('Invalid path id format.');
    }
    const saved = await this.repository.upsertPath(
      actorAccountId,
      cleanId,
      input,
    );
    await this.audit?.record({
      actorAccountId,
      action: 'admin.path_upserted',
      resourceType: 'learning_path',
      resourceId: cleanId,
      outcome: 'succeeded',
      metadata: { title: input.title },
    });
    return saved;
  }

  async deletePath(actorAccountId: string, pathId: string) {
    const deleted = await this.repository.deletePath(actorAccountId, pathId);
    if (!deleted) {
      throw new NotFoundException(`Learning path '${pathId}' not found.`);
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.path_deleted',
      resourceType: 'learning_path',
      resourceId: pathId,
      outcome: 'succeeded',
    });
    return { deleted: true, id: pathId };
  }

  listCheckpoints(query: { search?: string; status?: string; limit?: number }) {
    return this.repository.listCheckpoints(query);
  }

  async createCheckpoint(
    actorAccountId: string,
    input: UpsertAdminCheckpointDto,
  ) {
    this.validateCheckpointQuestions(input);
    const created = await this.repository.upsertCheckpoint(
      actorAccountId,
      input,
    );
    await this.audit?.record({
      actorAccountId,
      orgId: input.orgId ?? null,
      action: 'admin.checkpoint_created',
      resourceType: 'checkpoint',
      resourceId: created?.id ?? null,
      outcome: 'succeeded',
      metadata: {
        articleSlug: input.articleSlug,
        status: input.status ?? 'PUBLISHED',
      },
    });
    return created;
  }

  async updateCheckpoint(
    actorAccountId: string,
    checkpointId: string,
    input: UpsertAdminCheckpointDto,
  ) {
    this.validateCheckpointQuestions(input);
    const updated = await this.repository.upsertCheckpoint(
      actorAccountId,
      input,
      checkpointId,
    );
    if (!updated) {
      throw new NotFoundException('Checkpoint not found.');
    }
    await this.audit?.record({
      actorAccountId,
      orgId: input.orgId ?? null,
      action: 'admin.checkpoint_updated',
      resourceType: 'checkpoint',
      resourceId: checkpointId,
      outcome: 'succeeded',
      metadata: { articleSlug: input.articleSlug, status: updated.status },
    });
    return updated;
  }

  async deleteCheckpoint(actorAccountId: string, checkpointId: string) {
    const deleted = await this.repository.deleteCheckpoint(checkpointId);
    if (!deleted) {
      throw new NotFoundException('Checkpoint not found.');
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.checkpoint_deleted',
      resourceType: 'checkpoint',
      resourceId: checkpointId,
      outcome: 'succeeded',
    });
    return { deleted: true, id: checkpointId };
  }

  listOrganizations(query: {
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.repository.listOrganizations(query);
  }

  async updateOrganizationPlan(
    actorAccountId: string,
    orgId: string,
    input: UpdateOrgPlanDto,
  ) {
    const updated = await this.repository.updateOrganizationPlan(
      orgId,
      actorAccountId,
      input,
    );
    if (!updated) {
      throw new NotFoundException('Organization not found.');
    }
    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'admin.organization_plan_updated',
      resourceType: 'organization',
      resourceId: orgId,
      outcome: 'succeeded',
      metadata: {
        planTier: updated.planTier,
        seatLimit: updated.seatLimit,
        monthlyComputeCredits: updated.monthlyComputeCredits,
        grantedCredits: updated.grantedCredits,
      },
    });
    return updated;
  }

  getExecutionQueueSnapshot() {
    return this.repository.getExecutionQueueSnapshot();
  }

  listDeadLetters(limit = 50) {
    return this.repository.listDeadLetters(limit);
  }

  async replayDeadLetter(actorAccountId: string, id: string) {
    const res = await this.repository.replayDeadLetterOrOutbox(id);
    if (!res.replayed) {
      throw new NotFoundException('Dead-lettered or outbox event not found.');
    }
    await this.audit?.record({
      actorAccountId,
      action: 'admin.execution_dlq_replayed',
      resourceType: res.source ?? 'outbox',
      resourceId: id,
      outcome: 'succeeded',
      metadata: { source: res.source },
    });
    return res;
  }

  private validateCheckpointQuestions(input: UpsertAdminCheckpointDto): void {
    for (const q of input.questions) {
      if (q.correctIndex < 0 || q.correctIndex >= q.options.length) {
        throw new BadRequestException(
          `Question '${q.id}' correctIndex (${q.correctIndex}) is out of bounds for ${q.options.length} options.`,
        );
      }
    }
  }
}
