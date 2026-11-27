/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Conventional Commits configuration.
 *
 * semantic-release (configured under `release` in package.json) decides the
 * version bump from the commit TYPE alone: `feat` bumps the minor, `fix` and
 * `perf` bump the patch, and a `BREAKING CHANGE:` footer bumps the major.
 * Scopes here are advisory: they make changelogs and PR titles easier to scan,
 * but a commit with no scope or an unrecognised scope still triggers the right
 * bump.
 *
 * Type is enforced (level 2 = error). Scope is suggested (level 1 = warning):
 * the listed scopes are the conventional ones, but `feat:` or
 * `feat(custom-thing):` are accepted with a warning so contributors aren't
 * blocked.
 */
export default {
  extends: ['@commitlint/config-conventional'],
  // semantic-release commits the changelog as `chore(release): x.y.z [skip ci]`
  // with the full release notes in the body, whose markdown lines routinely
  // exceed body-max-line-length. The hook must not reject the tool's own
  // commit. Matched tightly so a hand-written `chore(release):` is still linted.
  ignores: [
    (message) =>
      /^chore\(release\): \d+\.\d+\.\d+\S* \[skip ci\]\n/.test(message),
  ],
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
