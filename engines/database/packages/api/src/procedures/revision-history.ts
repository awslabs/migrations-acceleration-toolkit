/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { publicProcedure } from '../init.js';
import { RevisionHistorySchema } from '../schema/revision-history.js';
import { loadRevisionHistory } from './revision-history-io.js';
import { deriveInventoryScope } from './inventory-io.js';

/**
 * Query procedure that returns RevisionMetadata entries for a given migration
 * ID, ordered chronologically (ascending timestamp).
 *
 * When `activityId` is provided it is treated as the **inventory scope** used
 * by the engine (i.e. the parent CallActivity chain of the invoking task,
 * derived from the compound activityId). The result is strictly filtered to
 * entries stamped with that scope — entries from sibling sub-workflows or
 * legacy untagged entries are excluded.
 *
 * Callers may pass either the raw activityId from a task state or an
 * already-derived scope; both forms are normalised to a scope before matching.
 */
export const getRevisionHistory = publicProcedure
  .input(
    z.object({
      migrationId: z.string().uuid(),
      activityId: z.string().optional(),
    }),
  )
  .output(RevisionHistorySchema)
  .query(async (opts) => {
    const { migrationId, activityId } = opts.input;
    const history = await loadRevisionHistory(migrationId);

    if (activityId) {
      // `activityId` may be a raw compound id (`Parent/Self`) or a top-level
      // id without a `/`. Derive the scope the same way the write side does
      // so reads line up with the stored `e.activityId`:
      // - `"Parent/Self"` → scope = `"Parent"`
      // - `"Self"` (top-level) → scope = `undefined` (stored as missing)
      const scope = deriveInventoryScope(activityId);
      history.entries = history.entries.filter((e) => e.activityId === scope);
    }

    history.entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    return history;
  });
