// ESLint flat config (ADR-012). Seam rules: MODULE_CONTRACTS.md §1 / §11.
import js from '@eslint/js'
import globals from 'globals'

const ENGINE_INTERNALS = {
  group: ['**/engine/**', '!**/engine/index.js', '!**/engine/testing/fake-engine.js'],
  message: 'CLI/UI may import only the public engine factories (MODULE_CONTRACTS.md §1).',
}

export default [
  { ignores: ['node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-control-regex': 'off',
    },
  },
  {
    files: ['bin/**/*.js', 'src/cli/**/*.js', 'src/ui/**/*.js', 'src/screens/**/*.js', 'src/commands/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'fs', message: 'No filesystem access in CLI/UI; go through the engine.' },
            { name: 'node:fs', message: 'No filesystem access in CLI/UI; go through the engine.' },
            { name: 'fs/promises', message: 'No filesystem access in CLI/UI.' },
            { name: 'node:fs/promises', message: 'No filesystem access in CLI/UI.' },
          ],
          patterns: [ENGINE_INTERNALS, { group: ['@octokit/*'], message: 'GitHub access belongs to the engine.' }],
        },
      ],
    },
  },
  {
    // TEMP: scripts/validate.js (Person A) is due for the Ajv rewrite (roadmap Week 0); warn until then.
    files: ['scripts/**/*.js'],
    rules: { 'no-unused-vars': 'warn' },
  },
  {
    files: ['src/engine/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['ink', 'react', 'commander', '@clack/prompts', 'chalk', 'ora', 'boxen'].map((name) => ({
            name,
            message: 'The engine must not depend on CLI/UI libraries (MODULE_CONTRACTS.md §1).',
          })),
          patterns: [{ group: ['**/cli/**', '**/ui/**'], message: 'The engine must not import CLI/UI code.' }],
        },
      ],
      'no-console': 'error',
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'exit', message: 'Throw CommitQuestError instead.' },
      ],
    },
  },
]
