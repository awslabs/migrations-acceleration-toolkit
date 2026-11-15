/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Conventional Commits configuration.
 *
 * The release tooling decides which stream to bump from FILE PATHS, not
 * from commit scopes (see nx.json `release.conventionalCommits.useCommitScope`
 * = false). Scopes here are advisory: they make changelogs and PR titles
 * easier to scan, but a commit with no scope or an unrecognised scope still
 * triggers the right bump as long as the files land in the right tree.
 *
 * Type is enforced (level 2 = error). Scope is suggested (level 1 = warning):
 * the listed scopes are the conventional ones, but `feat:` or
 * `feat(custom-thing):` are accepted with a warning so contributors aren't
 * blocked.
 */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [
      2,
      'always',
      [
        'feat',
        'fix',
        'perf',
        'refactor',
        'docs',
        'test',
        'build',
        'ci',
        'chore',
        'revert',
        'style',
      ],
    ],
    'scope-enum': [
      1,
      'always',
      [
        // Platform components (all roll up under the `platform/v*` stream)
        'platform',
        'frontend',
        'backend',
        'kiro-agent',
        'agents',
        'orchestrator',
        'common',
        'mcp-servers',
        'infra',
        // Engine streams
        'core',
        'database',
        'engines',
        // Cross-cutting
        'ci',
        'docs',
        'deps',
        'release',
      ],
    ],
    'scope-empty': [0],
    'header-max-length': [2, 'always', 100],
  },
};
