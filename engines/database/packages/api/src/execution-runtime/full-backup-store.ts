/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { databaseRecordStore } from './server-backup-files.js';

export interface IBackupFile {
  readonly name: string;
  readonly sizeBytes: number;
}

export interface IFullBackupRecord {
  readonly databaseName: string;
  readonly finishedAt: string;
  readonly files: IBackupFile[];
}

/** The database's record, never one a name such as `constructor` inherits. */
export function recordOf(
  records: Record<string, IFullBackupRecord>,
  databaseName: string,
): IFullBackupRecord | undefined {
  return Object.hasOwn(records, databaseName)
    ? records[databaseName]
    : undefined;
}

export function recordedBytes(record: IFullBackupRecord): number {
  return record.files.reduce((total, file) => total + file.sizeBytes, 0);
}

const records = databaseRecordStore<IFullBackupRecord>('full-backups');

export const saveFullBackupRecord = records.save;
export const loadFullBackupRecords = records.load;
