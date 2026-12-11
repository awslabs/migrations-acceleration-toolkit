/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { migrationSyncStackName } from '../execution-runtime/project-scoped-names.js';
import { listedMigrationDatabases } from '../execution-runtime/resolve-record.js';
import type { IInventoryRecord } from '../schema/inventory.js';

export const DMS_GUIDE = 'https://docs.aws.amazon.com/dms/latest/userguide';

/** What `<project>-migration-sync` holds where the customer runs DMS. */
export const CUSTOMER_DMS_SYNC_STACK_CONTENTS =
  "the DMS replication instance, with the DMS source secret and each database's source and target endpoints";

/** Tells the customer what name to restore each database under, then when to create its CDC task, and from where. */
export const CDC_TASK_CREATION_NOTE = `Restore each database under the name it has on the source, which its target endpoint connects to: the endpoint's connection test passes only once that database is restored. Once a database's backup is restored, create its [CDC-only task](${DMS_GUIDE}/CHAP_Task.CDC.html), starting from the backup's LSN.`;

/** Returns the sentence telling the customer to delete their CDC tasks before the project's stacks. */
export function cdcTaskDeletionNote(projectName: string): string {
  return `Before deleting the stacks, delete the CDC tasks you created on the DMS endpoints in \`${migrationSyncStackName(projectName)}\`: DMS doesn't delete an endpoint that a task still uses.`;
}

const MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE = 100;
/** A source and a target endpoint for each database. */
export const MAX_DMS_ENDPOINT_DATABASES =
  MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE / 2;

export const TOO_MANY_DMS_ENDPOINT_DATABASES = `A server's DMS endpoints fit at most ${MAX_DMS_ENDPOINT_DATABASES} Migration Databases: a DMS replication instance has at most ${MAX_DMS_ENDPOINTS_PER_REPLICATION_INSTANCE} endpoints by default, a source and a target for each database. To migrate a server with DMS, list at most ${MAX_DMS_ENDPOINT_DATABASES} of its databases in a new migration's inventory.`;

export function dmsEndpointDatabaseNames(record: IInventoryRecord): string[] {
  return [...new Set(listedMigrationDatabases(record))];
}
