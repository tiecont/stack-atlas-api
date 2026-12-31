import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import {
  safeOutboundHttpsFetch,
  type SafeOutboundResponse,
} from '../../../common/security/safe-outbound-http';
import { ExercisesService } from '../../execution/exercises/services/exercises.service';
import { ExerciseNotFoundError } from '../../execution/exercises/types/exercises.types';
import { OrganizationsService } from '../../organizations/services/organizations.service';
import { scrubPiiAndSecrets } from '../helpers/pii-scrubber';
import {
  generateCodeReview,
  generateSocraticHint,
  type CodeReviewOutput,
  type SocraticHintOutput,
} from '../helpers/socratic-analyzer';
import { AiCopilotRepository } from '../repositories/ai-copilot.repository';

/** Governed Socratic AI Copilot — strictly excludes hidden tests, scrubs PII, and honors org AI/ZDR policies. */
@Injectable()
export class AiCopilotService {
  constructor(
    @Inject(ExercisesService) private readonly exercises: ExercisesService,
    @Inject(AiCopilotRepository)
    private readonly repository: AiCopilotRepository,
    @Optional()
    @Inject(OrganizationsService)
    private readonly organizations?: OrganizationsService,
  ) {}

  async getHint(
    accountId: string,
    input: {
      exerciseId: string;
      runtime?: string;
      submissionId?: string;
      organizationId?: string;
      tier: 1 | 2 | 3;
      sourceFiles?: Array<{ path: string; content: string }>;
      sourceCode?: string;
      stdout?: string;
      lastStdout?: string;
      stderr?: string;
      lastStderr?: string;
    },
  ): Promise<SocraticHintOutput> {
    const governance = await this.resolveOrgGovernance(
      accountId,
      input.organizationId,
    );
    if (!governance.aiEnabled) {
      throw new StructuredProblemException(
        403,
        'ai_copilot_disabled',
        'AI Copilot is disabled by your organization governance policy.',
      );
    }

    // SECURITY INVARIANT: ONLY calls getPublicExercise() — NEVER reads hiddenTestFiles!
    let exercise;
    try {
      exercise = await this.exercises.getPublicExercise(input.exerciseId);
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

    const files =
      input.sourceFiles && input.sourceFiles.length > 0
        ? input.sourceFiles
        : input.sourceCode !== undefined
          ? [{ path: 'solution', content: input.sourceCode }]
          : [];
    if (files.length === 0) {
      throw new BadRequestException(
        'Either sourceFiles or sourceCode must be provided.',
      );
    }

    const combinedCode = files
      .map((f) => `// ${f.path}\n${f.content}`)
      .join('\n\n');
    const scrubbedCode = scrubPiiAndSecrets(combinedCode);
    const scrubbedStdout = scrubPiiAndSecrets(
      input.stdout ?? input.lastStdout ?? '',
    );
    const scrubbedStderr = scrubPiiAndSecrets(
      input.stderr ?? input.lastStderr ?? '',
    );
    const piiRedactedCount =
      scrubbedCode.redactionCount +
      scrubbedStdout.redactionCount +
      scrubbedStderr.redactionCount;

    const hint = generateSocraticHint({
      exercise,
      tier: input.tier,
      sourceCode: scrubbedCode.text,
      stdout: scrubbedStdout.text,
      stderr: scrubbedStderr.text,
      provider: governance.provider,
      zeroDataRetention: governance.zeroDataRetention,
      piiRedactedCount,
    });

    await this.repository.recordInteraction({
      orgId: governance.orgId,
      accountId,
      exerciseId: exercise.exerciseId,
      submissionId: input.submissionId ?? null,
      interactionType: 'HINT',
      hintTier: input.tier,
      provider: governance.provider,
      zeroDataRetention: governance.zeroDataRetention,
      piiRedactedCount,
      promptSummary: `tier=${input.tier} files=${files.length}`,
      responseSummary: hint.headline,
    });

    return hint;
  }

  async reviewSolution(
    accountId: string,
    input: {
      exerciseId: string;
      submissionId?: string;
      organizationId?: string;
      runtime: string;
      sourceFiles?: Array<{ path: string; content: string }>;
      sourceCode?: string;
    },
  ): Promise<CodeReviewOutput> {
    const governance = await this.resolveOrgGovernance(
      accountId,
      input.organizationId,
    );
    if (!governance.aiEnabled) {
      throw new StructuredProblemException(
        403,
        'ai_copilot_disabled',
        'AI Copilot is disabled by your organization governance policy.',
      );
    }

    let exercise;
    try {
      exercise = await this.exercises.getPublicExercise(input.exerciseId);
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

    const files =
      input.sourceFiles && input.sourceFiles.length > 0
        ? input.sourceFiles
        : input.sourceCode !== undefined
          ? [{ path: 'solution', content: input.sourceCode }]
          : [];
    if (files.length === 0) {
      throw new BadRequestException(
        'Either sourceFiles or sourceCode must be provided.',
      );
    }

    const combinedCode = files.map((f) => f.content).join('\n');
    const scrubbedCode = scrubPiiAndSecrets(combinedCode);

    const review = generateCodeReview({
      exercise,
      runtime: input.runtime,
      sourceCode: scrubbedCode.text,
      provider: governance.provider,
      zeroDataRetention: governance.zeroDataRetention,
      piiRedactedCount: scrubbedCode.redactionCount,
    });

    await this.repository.recordInteraction({
      orgId: governance.orgId,
      accountId,
      exerciseId: exercise.exerciseId,
      submissionId: input.submissionId ?? null,
      interactionType: 'REVIEW',
      hintTier: null,
      provider: governance.provider,
      zeroDataRetention: governance.zeroDataRetention,
      piiRedactedCount: scrubbedCode.redactionCount,
      promptSummary: `runtime=${input.runtime} files=${files.length}`,
      responseSummary: `overallScore=${review.overallScore}`,
    });

    return review;
  }

  /**
   * Executes a governed BYO-LLM outbound request through the SSRF-hardened
   * pre-connect DNS-pinning HTTPS client (`redirect: 'error'`).
   */
  async invokeByoLlmEndpoint(
    endpointUrl: string,
    payload: Record<string, unknown>,
    apiKey?: string,
  ): Promise<SafeOutboundResponse> {
    return safeOutboundHttpsFetch(endpointUrl, {
      method: 'POST',
      fieldLabel: 'byoLlmEndpoint',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(payload),
      timeoutMs: 10_000,
      redirect: 'error',
    });
  }

  private async resolveOrgGovernance(
    accountId: string,
    requestedOrgId?: string,
  ): Promise<{
    orgId: string | null;
    aiEnabled: boolean;
    zeroDataRetention: boolean;
    provider: string;
  }> {
    if (!this.organizations) {
      return {
        orgId: null,
        aiEnabled: true,
        zeroDataRetention: false,
        provider: 'deterministic-offline',
      };
    }

    if (typeof this.organizations.resolveEffectiveAiGovernance === 'function') {
      return this.organizations.resolveEffectiveAiGovernance(
        accountId,
        requestedOrgId,
      );
    }

    const org = await this.organizations.findPrimaryOrgForUser(accountId);
    if (!org) {
      return {
        orgId: null,
        aiEnabled: true,
        zeroDataRetention: false,
        provider: 'deterministic-offline',
      };
    }
    return {
      orgId: org.id,
      aiEnabled: org.aiEnabled,
      zeroDataRetention: org.zeroDataRetention,
      provider: 'deterministic-offline',
    };
  }
}
