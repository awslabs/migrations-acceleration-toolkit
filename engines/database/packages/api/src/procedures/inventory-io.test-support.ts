/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import type { z } from 'zod';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IInventoryData } from '../schema/discovery.js';
import {
  MigrationExecutionSettingsSchema,
  type DatabaseExecutionSettingsSchema,
} from '../schema/execution-settings.js';
import { getInventoryDir, saveExecutionSettings } from './inventory-io.js';

/** A database the assessment finished for. */
export function assessedRecord(
  dbIdentifier: string,
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier,
    assessmentStatus: 'success',
    ...overrides,
  } as unknown as IInventoryRecord;
}

export async function writeInventoryRevision(
  migrationId: string,
  records: IInventoryRecord[],
  uploadedAt = '2026-10-05T00:00:00.000Z',
): Promise<void> {
  const revision: IInventoryData = {
    migrationId,
    revisionId: randomUUID(),
    records,
    uploadedAt,
  };
  const dir = getInventoryDir(migrationId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    join(dir, `${revision.revisionId}.json`),
    JSON.stringify(revision),
    'utf-8',
  );
}

/** Saves each database's settings, as Data Migration Settings does. */
export async function saveDatabaseSettings(
  migrationId: string,
  databases: Record<string, z.input<typeof DatabaseExecutionSettingsSchema>>,
): Promise<void> {
  await saveExecutionSettings(
    migrationId,
    MigrationExecutionSettingsSchema.parse({ migrationId, databases }),
  );
}
