/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { entityStore } from './entity-store-path.js';

const exportScnStore = entityStore<{ scn: string }>('export-scn.json');

/**
 * Persists the Source CURRENT_SCN captured at Export time (Path B, §6.4.1
 * B1). a1DataPumpExport writes it right after Export completes;
 * ab3StartDmsCdc reads it as the CDC start position.
 */
export async function saveExportScn(
  migrationId: string,
  entityId: string | undefined,
  scn: string,
): Promise<void> {
  await exportScnStore.save(migrationId, entityId, { scn });
}

/**
 * Forget the database's Export SCN. UA3's refresh calls this as it sends the
 * wave back to A1: the new Export is taken at a newer SCN, and a value left
 * from the first pass would start CDC there if the new Export did not write
 * one. DMS would then apply again changes the new dump already holds, which
 * duplicates rows in a table without a primary key. With the value gone,
 * ab3StartDmsCdc stops and asks for it instead.
 */
export const clearExportScn = exportScnStore.clear;

export async function loadExportScn(
  migrationId: string,
  entityId: string | undefined,
): Promise<string | null> {
  return (await exportScnStore.load(migrationId, entityId))?.scn ?? null;
}
