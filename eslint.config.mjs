import tseslint from 'typescript-eslint';

const BOUNDED_CONTEXTS = [
  'identity',
  'learner-workspace',
  'content',
  'execution',
  'learning',
  'credentials',
  'tenant-governance',
  'commercial',
  'notifications',
];

const contextBoundaryRules = BOUNDED_CONTEXTS.map((ctx) => {
  const others = BOUNDED_CONTEXTS.filter((c) => c !== ctx);
  return {
    files: [`src/modules/${ctx}/**/*.ts`],
    ignores: [`src/modules/${ctx}/**/*.spec.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: others.flatMap((other) => [
            {
              group: [
                `**/modules/${other}/domain/**`,
                `**/modules/${other}/application/**`,
                `**/modules/${other}/infrastructure/**`,
                `**/modules/${other}/presentation/**`,
                `../${other}/domain/**`,
                `../${other}/application/**`,
                `../${other}/infrastructure/**`,
                `../${other}/presentation/**`,
              ],
              message: `Bounded Context boundary violation: '${ctx}' must import '${other}' via 'modules/${other}/public' or communicate via Domain Events.`,
            },
          ]),
        },
      ],
    },
  };
});

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: {
        process: 'readonly',
      },
    },
  },
  {
    files: ['src/modules/*/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            '@nestjs/common',
            '@nestjs/core',
            '@nestjs/config',
            'pg',
            'kafkajs',
            'express',
          ],
          patterns: [
            {
              group: ['**/infrastructure/**', '**/presentation/**', '**/database/**'],
              message:
                'Domain layer must stay framework-free and must not depend on infrastructure, presentation, or database.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/modules/*/application/**/*.ts'],
    ignores: ['src/modules/*/application/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/presentation/**', '**/infrastructure/**'],
              message:
                'Application layer must not import presentation or infrastructure adapters directly; use Ports.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/modules/*/presentation/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/infrastructure/**', '**/repositories/**'],
              message:
                'Presentation layer must call application services/use-cases rather than repositories or infrastructure directly.',
            },
          ],
        },
      ],
    },
  },
  ...contextBoundaryRules,
);
