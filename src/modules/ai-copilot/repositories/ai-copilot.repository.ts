import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { TenantContextService } from '../../organizations/services/tenant-context.service';

export interface RecordAiInteractionInput {
  orgId: string | null;
  accountId: string;
  exerciseId: string;
  submissionId: string | null;
  interactionType: 'HINT' | 'REVIEW';
  hintTier: 1 | 2 | 3 | null;
  provider: string;
  zeroDataRetention: boolean;
  piiRedactedCount: number;
  promptSummary: string | null;
  responseSummary: string | null;
}

@Injectable()
export class AiCopilotRepository {
  constructor(
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContext?: TenantContextService,
  ) {}

  async recordInteraction(input: RecordAiInteractionInput): Promise<void> {
    if (!this.tenantContext) return;
    const execute = async (client: import('pg').PoolClient) => {
      await client.query(
        `INSERT INTO stack_atlas.ai_interaction_audit (
           id, org_id, account_id, exercise_id, submission_id,
           interaction_type, hint_tier, provider, zero_data_retention,
           pii_redacted_count, prompt_summary, response_summary
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          randomUUID(),
          input.orgId,
          input.accountId,
          input.exerciseId,
          input.submissionId,
          input.interactionType,
          input.hintTier,
          input.provider,
          input.zeroDataRetention,
          input.piiRedactedCount,
          input.zeroDataRetention ? null : input.promptSummary,
          input.zeroDataRetention ? null : input.responseSummary,
        ],
      );
    };

    if (input.orgId) {
      await this.tenantContext.runInOrgContext(input.orgId, execute);
    } else {
      await this.tenantContext.runWithSystemBypass(execute);
    }
  }
}
