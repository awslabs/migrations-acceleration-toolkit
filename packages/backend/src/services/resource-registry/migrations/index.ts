/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import baseSchema from './0001-base-schema.js';

/**
 * APPEND ONLY: a migration's index here is the schema version it produces, so
 * `MIGRATIONS.length` is the newest schema this build understands and the two
 * cannot drift. Editing a shipped entry leaves databases already stamped at that
 * version holding the old shape while reporting the new one — add an entry
 * instead.
 *
 * One numbered file per migration, each default-exporting its SQL, and nothing
 * defined inline here — so the directory listing is the complete manifest.
 * `migrations.test.ts` enforces it.
 *
 * They are `.ts` rather than `.sql` because `:mat/backend` is imported at runtime
 * by other packages (mcp-servers today), and a `.sql` import obliges every
 * consumer's bundler and test runner to be taught a loader — which fails in CI
 * rather than locally when one is missed.
 *
 * Order lives in this array rather than in filename sorting, so a numbering slip
 * shows up as a diff here instead of silently reordering.
 */
export const MIGRATIONS: readonly string[] = [baseSchema];
