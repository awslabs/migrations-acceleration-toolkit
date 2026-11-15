/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import {
  RevisionHistorySchema,
  type IRevisionHistory,
  type IRevisionMetadata,
} from '../schema/revision-history.js';

const REVISION_HISTORY_FILENAME = 'revision-history.json';

function getDataDir(): string {
  return process.env.DATA_DIR || '/data';
}

export function getInventoryDir(migrationId: string): string {
  return join(getDataDir(), 'migrations', migrationId, 'inventory');
}

function getRevisionHistoryPath(migrationId: string): string {
  return join(getInventoryDir(migrationId), REVISION_HISTORY_FILENAME);
}

/**
 * Load the revision history for a migration.
 * Returns an empty history if the file doesn't exist or is corrupted.
 */
export async function loadRevisionHistory(
  migrationId: string,
): Promise<IRevisionHistory> {
  const filePath = getRevisionHistoryPath(migrationId);
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(content);
    return RevisionHistorySchema.parse(parsed);
  } catch {
    return { migrationId, entries: [] };
  }
}

/**
 * Append a RevisionMetadata entry to the history file using read-modify-write.
 * Creates the file and directory if they don't exist.
 */
export async function appendRevisionMetadata(
  migrationId: string,
  metadata: IRevisionMetadata,
): Promise<void> {
  const history = await loadRevisionHistory(migrationId);
  history.entries.push(metadata);

  const inventoryDir = getInventoryDir(migrationId);
  await fs.mkdir(inventoryDir, { recursive: true });

  const filePath = getRevisionHistoryPath(migrationId);
  await fs.writeFile(filePath, JSON.stringify(history, null, 2), 'utf-8');
}

export { REVISION_HISTORY_FILENAME };
