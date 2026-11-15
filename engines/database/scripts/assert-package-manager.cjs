/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Fail an install that was started with the wrong package manager.
 *
 * This engine is a standalone npm workspaces project (README.md) living inside
 * a repository whose platform packages are a pnpm workspace. The two must never
 * manage the same node_modules tree: npm retires an existing entry to
 * .<name>-<hash> before replacing it, and if that entry is a pnpm symlink an
 * interrupted run leaves the retired symlink behind. Because the hash is
 * derived from the path, every later install then fails with ENOTDIR, since a
 * directory cannot be renamed over a symlink. Recovery requires deleting the
 * whole tree, so the cheapest fix is to reject the wrong tool up front.
 *
 * Usage (as a preinstall script): node scripts/assert-package-manager.cjs npm
 *
 * Deliberately a local copy rather than a reference to ../../scripts: this
 * directory is a reference implementation that must keep working when it is
 * extracted on its own. It is also dependency-free, because preinstall runs
 * before node_modules exists and shelling out to `npx only-allow` would make
 * CI installs depend on a registry fetch.
 */

const expected = process.argv[2];

if (!expected) {
  console.error(
    'assert-package-manager: expected a package manager name as the first argument',
  );
  process.exit(1);
}

// Both npm and pnpm set npm_config_user_agent for lifecycle scripts, e.g.
//   "npm/10.9.8 node/v22.22.3 darwin arm64 workspaces/false"
//   "pnpm/11.8.0 npm/? node/v22.22.3 darwin arm64"
// pnpm names itself first, so the leading token identifies the real runner.
const userAgent = process.env.npm_config_user_agent;

// No user agent means this was not run through a package manager's lifecycle
// (a direct `node scripts/...` invocation, for instance). Nothing to assert.
if (!userAgent) {
  process.exit(0);
}

const actual = userAgent.split('/')[0];

if (actual !== expected) {
  console.error(
    [
      '',
      `✖ Use ${expected} to install dependencies in engines/database (got ${actual}).`,
      '',
      '  This engine is a standalone npm workspaces project. Installing it with',
      '  pnpm corrupts node_modules in a way that only `rm -rf` can undo —',
      '  see scripts/assert-package-manager.cjs.',
      '',
      `  Run: ${expected} install`,
      '',
    ].join('\n'),
  );
  process.exit(1);
}
