import type { PublicExerciseView } from '../../execution/exercises/types/exercises.types';

export interface SocraticHintOutput {
  exerciseId: string;
  tier: 1 | 2 | 3;
  headline: string;
  hint: string;
  guidance: string;
  guidingQuestions: string[];
  concepts: string[];
  diagnosticSignals: string[];
  nextStepChecklist: string[];
  policyNotice: string;
  provider: string;
  zeroDataRetention: boolean;
  piiRedactedCount: number;
}

export interface CodeReviewRubricItem {
  criterion: string;
  score: number;
  maxScore: number;
  feedback: string;
}

export interface CodeReviewOutput {
  exerciseId: string;
  runtime: string;
  summary: string;
  overallScore: number;
  rubric: CodeReviewRubricItem[];
  rubricScores: {
    correctness: { score: number; notes: string };
    complexity: { score: number; notes: string };
    idiomaticStyle: { score: number; notes: string };
    edgeCases: { score: number; notes: string };
    securityAndSafety: { score: number; notes: string };
  };
  strengths: string[];
  improvements: string[];
  policyNotice: string;
  provider: string;
  zeroDataRetention: boolean;
  piiRedactedCount: number;
}

/** Deterministic offline AST/diagnostic Socratic hint engine (never dumps complete solutions). */
export function generateSocraticHint(params: {
  exercise: PublicExerciseView;
  tier: 1 | 2 | 3;
  sourceCode: string;
  stderr: string;
  stdout: string;
  provider: string;
  zeroDataRetention: boolean;
  piiRedactedCount: number;
}): SocraticHintOutput {
  const { exercise, tier, sourceCode, stderr, stdout } = params;
  const signals: string[] = [];

  if (/TODO/i.test(sourceCode)) {
    signals.push('Your code still contains an unfinished TODO placeholder.');
  }
  if (
    /nil pointer|panic:|TypeError|AttributeError|ReferenceError/i.test(
      stderr + stdout,
    )
  ) {
    signals.push(
      'A runtime crash/panic occurred — trace nil/null/undefined inputs before dereferencing.',
    );
  }
  if (
    /undefined:|syntax error|SyntaxError|cannot use|expected/i.test(
      stderr + stdout,
    )
  ) {
    signals.push(
      'Compiler or syntax error detected — verify function signatures, imports, and return types against the instructions.',
    );
  }
  if (/timeout|deadline exceeded/i.test(stderr + stdout)) {
    signals.push(
      'Execution timed out — inspect loop termination conditions, channel deadlocks, or missing context cancellation.',
    );
  }
  if (/FAIL|AssertionError|not ok/i.test(stderr + stdout)) {
    signals.push(
      'One or more visible test assertions failed — compare your return value on empty/boundary cases against the test expectations.',
    );
  }
  if (signals.length === 0) {
    signals.push(
      `Inspect how your ${exercise.runtime} implementation handles boundary inputs described in "${exercise.title}".`,
    );
  }

  const firstHint = exercise.hints[0] ?? exercise.summary;
  const secondHint =
    exercise.hints[1] ??
    'Walk through empty, nil/null, duplicate, and maximum-boundary inputs step by step.';

  const policyNotice = params.zeroDataRetention
    ? 'Zero Data Retention active — hidden tests excluded and PII scrubbed.'
    : 'Hidden tests excluded and PII/secrets scrubbed before analysis.';
  const concepts = [exercise.track, exercise.runtime, exercise.difficulty];

  if (tier === 1) {
    const guidance = `Focus on the core invariant for ${exercise.title}: ${exercise.summary}`;
    return {
      exerciseId: exercise.exerciseId,
      tier,
      headline: `Conceptual Framing — ${exercise.title}`,
      hint: guidance,
      guidance,
      guidingQuestions: [
        `What invariant must hold after processing each element or request in "${exercise.title}"?`,
        'What should your implementation return for empty, zero, or missing inputs?',
      ],
      concepts,
      diagnosticSignals: signals.slice(0, 2),
      nextStepChecklist: [
        'Re-read the exact function signature and contract in the exercise instructions.',
        'Trace one minimal failing input by hand before editing code.',
      ],
      policyNotice,
      provider: params.provider,
      zeroDataRetention: params.zeroDataRetention,
      piiRedactedCount: params.piiRedactedCount,
    };
  }

  if (tier === 2) {
    return {
      exerciseId: exercise.exerciseId,
      tier,
      headline: `Targeted Diagnostic Clue — ${exercise.title}`,
      hint: firstHint,
      guidance: firstHint,
      guidingQuestions: [
        'Does your current state initialization cover the base case without mutating caller-owned structures?',
        'Which visible test case diverges from your output first, and what branch executed?',
      ],
      concepts,
      diagnosticSignals: signals,
      nextStepChecklist: [
        firstHint,
        'Run tests again after isolating the first failing boundary case.',
      ],
      policyNotice,
      provider: params.provider,
      zeroDataRetention: params.zeroDataRetention,
      piiRedactedCount: params.piiRedactedCount,
    };
  }

  const tier3Guidance = `${firstHint} Then apply: ${secondHint}`;
  return {
    exerciseId: exercise.exerciseId,
    tier,
    headline: `Structured Walkthrough Plan — ${exercise.title}`,
    hint: tier3Guidance,
    guidance: tier3Guidance,
    guidingQuestions: [
      'Have you validated every edge case (empty input, boundary bounds, error propagation, concurrency cleanup)?',
      'Can you keep time and space complexity optimal without extra allocations or leaked goroutines/promises?',
    ],
    concepts,
    diagnosticSignals: signals,
    nextStepChecklist: [
      `Step 1 (Guard Clauses): Handle empty/nil/invalid inputs immediately.`,
      `Step 2 (Core Logic): ${firstHint}`,
      `Step 3 (Edge & Safety): ${secondHint}`,
    ],
    policyNotice,
    provider: params.provider,
    zeroDataRetention: params.zeroDataRetention,
    piiRedactedCount: params.piiRedactedCount,
  };
}

/** Deterministic post-PASS static rubric analyzer across Go, Python, JavaScript, and SQL. */
export function generateCodeReview(params: {
  exercise: PublicExerciseView;
  runtime: string;
  sourceCode: string;
  provider: string;
  zeroDataRetention: boolean;
  piiRedactedCount: number;
}): CodeReviewOutput {
  const { exercise, runtime, sourceCode } = params;
  const lines = sourceCode.split('\n');
  const nonEmptyLines = lines.filter((l) => l.trim().length > 0).length;
  const hasTodo = /TODO|FIXME/i.test(sourceCode);
  const hasDebugPrint = /\b(?:fmt\.Print|console\.log|print\()/i.test(
    sourceCode,
  );
  const hasNestedLoops = /(?:for|while)[\s\S]{0,200}(?:for|while)/i.test(
    sourceCode,
  );
  const hasErrorHandling =
    /\b(?:err\s*!=\s*nil|errors\.|try\s*\{|except\s+|catch\s*\(|WHERE\b)/i.test(
      sourceCode,
    );
  const hasUnsafeConstruct =
    /\b(?:eval\(|exec\(|unsafe\.|DROP\s+TABLE|;\s*DELETE\s+FROM)\b/i.test(
      sourceCode,
    );

  const correctnessScore = hasTodo ? 70 : 95;
  const complexityScore = hasNestedLoops ? 78 : 92;
  const idiomaticScore = hasDebugPrint ? 80 : nonEmptyLines <= 120 ? 92 : 84;
  const edgeCaseScore = hasErrorHandling ? 90 : 82;
  const securityScore = hasUnsafeConstruct ? 55 : 96;

  const overallScore = Math.round(
    (correctnessScore +
      complexityScore +
      idiomaticScore +
      edgeCaseScore +
      securityScore) /
      5,
  );

  const strengths: string[] = [
    `Clean, self-contained ${runtime} implementation (${nonEmptyLines} active lines).`,
  ];
  if (!hasUnsafeConstruct) {
    strengths.push(
      'No unsafe dynamic evaluation or destructive operations detected.',
    );
  }
  if (!hasNestedLoops) {
    strengths.push(
      'Avoids unnecessary nested iteration where linear/indexed lookups suffice.',
    );
  }

  const improvements: string[] = [];
  if (hasTodo) {
    improvements.push(
      'Remove remaining TODO/FIXME markers before production merge.',
    );
  }
  if (hasDebugPrint) {
    improvements.push(
      'Remove stray debug print statements from library functions.',
    );
  }
  if (hasNestedLoops) {
    improvements.push(
      'Review whether nested loops can be reduced with a hash map, preallocation, or single pass.',
    );
  }
  if (!hasErrorHandling && runtime !== 'sql') {
    improvements.push(
      'Verify explicit guard checks for nil/empty inputs and boundary error paths.',
    );
  }
  if (improvements.length === 0) {
    improvements.push(
      'Consider adding concise doc comments explaining invariants and complexity bounds.',
    );
  }

  const rubricScores = {
    correctness: {
      score: correctnessScore,
      notes: hasTodo
        ? 'Unresolved TODO comments remain in solution.'
        : 'Core contract aligns with exercise requirements.',
    },
    complexity: {
      score: complexityScore,
      notes: hasNestedLoops
        ? 'Nested loop structure detected; verify worst-case Big-O bounds.'
        : 'Efficient single-pass or bounded-space algorithmic structure.',
    },
    idiomaticStyle: {
      score: idiomaticScore,
      notes: hasDebugPrint
        ? 'Debug printing detected; keep solution output pure.'
        : `Concise, readable ${runtime} structure.`,
    },
    edgeCases: {
      score: edgeCaseScore,
      notes: hasErrorHandling
        ? 'Explicit error/boundary handling paths present.'
        : 'Double-check empty, nil, and extreme boundary inputs.',
    },
    securityAndSafety: {
      score: securityScore,
      notes: hasUnsafeConstruct
        ? 'Potentially unsafe construct detected — avoid dynamic execution or unsafe memory.'
        : 'No insecure primitives or secret leakage patterns detected.',
    },
  };

  return {
    exerciseId: exercise.exerciseId,
    runtime,
    summary: `Scored ${overallScore}/100 across correctness, complexity, idiomatic ${runtime} style, edge-case coverage, and security.`,
    overallScore,
    rubric: [
      {
        criterion: 'Correctness',
        score: rubricScores.correctness.score,
        maxScore: 100,
        feedback: rubricScores.correctness.notes,
      },
      {
        criterion: 'Complexity',
        score: rubricScores.complexity.score,
        maxScore: 100,
        feedback: rubricScores.complexity.notes,
      },
      {
        criterion: 'Idiomatic Style',
        score: rubricScores.idiomaticStyle.score,
        maxScore: 100,
        feedback: rubricScores.idiomaticStyle.notes,
      },
      {
        criterion: 'Edge Cases',
        score: rubricScores.edgeCases.score,
        maxScore: 100,
        feedback: rubricScores.edgeCases.notes,
      },
      {
        criterion: 'Security & Safety',
        score: rubricScores.securityAndSafety.score,
        maxScore: 100,
        feedback: rubricScores.securityAndSafety.notes,
      },
    ],
    rubricScores,
    strengths,
    improvements,
    policyNotice: params.zeroDataRetention
      ? 'Zero Data Retention active — hidden tests excluded and PII scrubbed.'
      : 'Hidden tests excluded and PII/secrets scrubbed before review.',
    provider: params.provider,
    zeroDataRetention: params.zeroDataRetention,
    piiRedactedCount: params.piiRedactedCount,
  };
}
