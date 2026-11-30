/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * conventional-changelog preset for semantic-release.
 *
 * Referenced as `config` by both @semantic-release/commit-analyzer and
 * @semantic-release/release-notes-generator (see `release.plugins` in
 * package.json), which share one preset so that commit parsing and changelog
 * rendering can never disagree.
 *
 * WHY THIS FILE EXISTS INSTEAD OF `"preset": "conventionalcommits"`:
 * both plugins resolve a named preset with
 * `importFrom.silent(<plugin dir>, 'conventional-changelog-<preset>')`, which
 * walks up from inside node_modules/.pnpm and finds the v7 copy that
 * @commitlint/config-conventional depends on, hoisted into
 * node_modules/.pnpm/node_modules. v7 returns `{ parserOpts, writerOpts }`
 * while the plugins read `{ parser, writer }`, so every option silently
 * resolved to undefined: no section headings and no `hidden` filtering, just a
 * flat list of every commit. Importing the preset here resolves it from the
 * workspace root instead, where our own dependency lives. Do not "simplify"
 * this back to `preset` while commitlint still depends on v7.
 *
 * WHY THE PRESET IS PINNED TO v8: @semantic-release/release-notes-generator@14
 * bundles conventional-changelog-writer@8. Preset v9+ requires writer@9 or
 * newer and fails at render time with "Missing helper". Keep the preset on v8
 * until release-notes-generator ships a newer writer.
 *
 * To show a type in the changelog, give it a `section`. To keep it out, set
 * `hidden: true`. Commits marked breaking (`feat!:` or a `BREAKING CHANGE:`
 * footer) are always listed, whatever their type.
 */
import createPreset from 'conventional-changelog-conventionalcommits';

export const types = [
  { type: 'feat', section: 'Features' },
  { type: 'fix', section: 'Bug Fixes' },
  { type: 'perf', section: 'Performance Improvements' },
  { type: 'revert', section: 'Reverts' },
  { type: 'docs', section: 'Documentation' },
  { type: 'refactor', hidden: true },
  { type: 'test', hidden: true },
  { type: 'build', hidden: true },
  { type: 'ci', hidden: true },
  { type: 'chore', hidden: true },
  { type: 'style', hidden: true },
];

export default async function changelogPreset() {
  return createPreset({ types });
}
