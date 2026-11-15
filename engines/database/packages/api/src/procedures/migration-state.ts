/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { InventoryDataSchema } from '../schema/discovery.js';
import { deriveInventoryScope, getInventoryDir } from './inventory-io.js';
import { promises as fs } from 'fs';
import { join } from 'path';
import { z } from 'zod';

type InventoryRevision = z.infer<typeof InventoryDataSchema>;

/**
 * Load every revision file for a migration. Ordered by uploadedAt ascending.
 * Revisions without a parseable `uploadedAt` sort first.
 */
async function loadAllRevisions(
  migrationId: string,
): Promise<InventoryRevision[]> {
  const inventoryDir = getInventoryDir(migrationId);
  let files: string[];
  try {
    files = await fs.readdir(inventoryDir);
  } catch {
    return [];
  }

  const jsonFiles = files.filter(
    (f) => f.endsWith('.json') && f !== 'revision-history.json',
  );
  const revisions: InventoryRevision[] = [];

  for (const file of jsonFiles) {
    try {
      const content = await fs.readFile(join(inventoryDir, file), 'utf-8');
      revisions.push(JSON.parse(content) as InventoryRevision);
    } catch {
      // Skip unreadable files
    }
  }

  revisions.sort((a, b) =>
    (a.uploadedAt || '').localeCompare(b.uploadedAt || ''),
  );
  return revisions;
}

/**
 * Get the current inventory for a migration.
 *
 * When `activityId` is provided it is interpreted as an inventory scope (the
 * caller may pass either a raw compound activityId like `Parent/Self` or an
 * already-derived scope like `Parent` — both are normalised) and only the
 * latest revision for that scope is returned.
 *
 * When `activityId` is omitted, the result unions the latest revision from
 * every scope present for the migration, so the migration-level overview
 * pilet sees every sub-workflow's inventory side-by-side.
 */
export const getLatestInventory = publicProcedure
  .input(
    z.object({
      migrationId: z.string().describe('The migration ID'),
      activityId: z
        .string()
        .optional()
        .describe(
          'Fully-qualified BPMN activity path (or derived scope); when set, filters to this sub-workflow only',
        ),
    }),
  )
  .output(
    z.object({
      records: z.array(z.any()),
      revisionId: z.string().optional(),
      uploadedAt: z.string().optional(),
      totalRecords: z.number(),
    }),
  )
  .query(async (opts) => {
    const { migrationId, activityId } = opts.input;
    const revisions = await loadAllRevisions(migrationId);

    if (revisions.length === 0) {
      return { records: [], totalRecords: 0 };
    }

    // Keep the newest revision per scope. Legacy revisions without
    // `activityId` land under a single implicit empty-string scope.
    const latestByScope = new Map<string, InventoryRevision>();
    for (const revision of revisions) {
      const key = revision.activityId ?? '';
      const existing = latestByScope.get(key);
      if (
        !existing ||
        (revision.uploadedAt || '') > (existing.uploadedAt || '')
      ) {
        latestByScope.set(key, revision);
      }
    }

    // When the caller specifies an activity, narrow to that scope. Use the
    // same derivation as the write side so the lookup matches stored values:
    //   - `"Parent/Self"` → scope = `"Parent"`
    //   - `"Self"` (top-level) → scope = undefined → stored as '' bucket
    if (activityId) {
      const scope = deriveInventoryScope(activityId) ?? '';
      const picked = latestByScope.get(scope);
      if (!picked) return { records: [], totalRecords: 0 };
      return {
        records: picked.records,
        revisionId: picked.revisionId,
        uploadedAt: picked.uploadedAt,
        totalRecords: picked.records.length,
      };
    }

    const picked = Array.from(latestByScope.values());
    const mergedRecords = picked.flatMap((r) => r.records);
    const newest = picked.reduce((a, b) =>
      (a.uploadedAt || '') >= (b.uploadedAt || '') ? a : b,
    );

    return {
      records: mergedRecords,
      revisionId: newest.revisionId,
      uploadedAt: newest.uploadedAt,
      totalRecords: mergedRecords.length,
    };
  });
