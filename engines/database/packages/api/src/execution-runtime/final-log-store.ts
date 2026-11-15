/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { databaseRecordStore } from './server-backup-files.js';

/** The final log backup MAT took of a database, last time it took one. */
export interface IFinalLogRecord {
  readonly databaseName: string;
  readonly fileName: string;
}

const records = databaseRecordStore<IFinalLogRecord>('final-log-backups');

/** Replaces the database's record, as each retry takes its final log again. */
export const saveFinalLogRecord = records.save;
export const loadFinalLogRecords = records.load;
