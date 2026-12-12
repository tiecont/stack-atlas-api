import { Inject, Injectable, Logger } from '@nestjs/common';
import { validateExecutionResultEvent } from '../../contracts/execution-contract-v1';
import { SubmissionsRepository } from '../repositories/submissions.repository';
import type { ApplyExecutionResultOutcome } from '../types/submissions.types';

/** Validates and applies `execution.result.v1` events atomically with event-ID deduplication. */
@Injectable()
export class SubmissionResultService {
  private readonly logger = new Logger(SubmissionResultService.name);

  constructor(
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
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

    return outcome;
  }
}
