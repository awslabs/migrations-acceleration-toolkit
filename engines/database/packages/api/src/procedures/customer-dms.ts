/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { migrationSyncStackName } from '../execution-runtime/project-scoped-names.js';

export const DMS_GUIDE = 'https://docs.aws.amazon.com/dms/latest/userguide';

/** What `<project>-migration-sync` holds where the customer runs DMS. */
export const SYNC_STACK_CONTENTS =
  "the DMS replication instance, with the DMS source secret and each database's source and target endpoints";

/** The sentence telling the customer when to create each database's CDC task, and from where. */
export const CDC_TASK_CREATION_NOTE = `Once a database's backup is restored, create its [CDC-only task](${DMS_GUIDE}/CHAP_Task.CDC.html), starting from the backup's LSN.`;

/** Returns the sentence telling the customer to delete their CDC tasks before the project's stacks. */
export function cdcTaskDeletionNote(projectName: string): string {
  return `Before that, delete the CDC tasks you created on the DMS endpoints in \`${migrationSyncStackName(projectName)}\`: DMS doesn't delete an endpoint that a task still uses.`;
}
