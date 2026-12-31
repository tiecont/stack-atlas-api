import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BillingService } from '../../../billing/services/billing.service';
import { LearningService } from '../../../learning/services/learning.service';
import { validateExecutionResultEvent } from '../../contracts/execution-contract-v1';
import { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  SUBMISSION_STATUS,
  type ApplyExecutionResultOutcome,
} from '../types/submissions.types';
import { SubmissionEventsService } from './submission-events.service';

/** Validates and applies `execution.result.v1` events atomically with event-ID deduplication, SSE push, learning evidence, and compute credit metering. */
@Injectable()
export class SubmissionResultService {
  private readonly logger = new Logger(SubmissionResultService.name);

  constructor(
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
    @Optional()
    @Inject(SubmissionEventsService)
    private readonly events?: SubmissionEventsService,
    @Optional()
    @Inject(LearningService)
    private readonly learning?: LearningService,
    @Optional()
    @Inject(BillingService)
    private readonly billing?: BillingService,
  ) {}

  async applyResultEvent(
    rawEvent: unknown,
  ): Promise<ApplyExecutionResultOutcome> {
    const event = validateExecutionResultEvent(rawEvent);
    const outcome = await this.repository.applyExecutionResult(event);

    this.logger.log(
      JSON.stringify({
        event: outcome.applied
          ? 'execution_result_applied'
          : 'execution_result_deduplicated',
        eventId: outcome.eventId,
        submissionId: event.data.submission_id,
        executionId: outcome.executionId,
        correlationId: event.correlation_id,
        status: outcome.applied ? outcome.submission.status : undefined,
      }),
    );

    if (outcome.applied) {
      this.events?.publishUpdate(outcome.submission, outcome.eventId);

      const isScratchpad = outcome.submission.executionMode === 'scratchpad';

      if (
        !isScratchpad &&
        outcome.submission.status === SUBMISSION_STATUS.PASSED &&
        this.learning
      ) {
        try {
          await this.learning.recordPassedSubmissionEvidence({
            accountId: outcome.submission.accountId,
            exerciseId: outcome.submission.exerciseId,
            submissionId: outcome.submission.id,
            runtime: outcome.submission.runtime,
          });
        } catch (error) {
          this.logger.warn(
            `Failed to record learning evidence for submission ${outcome.submission.id}: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      }

      if (!isScratchpad && this.billing) {
        try {
          await this.billing.recordExecutionComputeUsage({
            accountId: outcome.submission.accountId,
            submissionId: outcome.submission.id,
            durationMs: outcome.submission.durationMs ?? 0,
            runtime: outcome.submission.runtime,
            ...(outcome.submission.orgId !== undefined
              ? { orgId: outcome.submission.orgId }
              : {}),
          });
        } catch (error) {
          this.logger.warn(
            `Failed to meter compute credits for submission ${outcome.submission.id}: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      }
    }

    return outcome;
  }
}
