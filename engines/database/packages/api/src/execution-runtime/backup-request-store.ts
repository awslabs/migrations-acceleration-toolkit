/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { readJsonFile, writeJsonFile } from './json-file.js';
import { assertProjectName } from './project-scoped-names.js';
import {
  serverBackupsFile,
  type ServerBackups,
} from './server-backup-files.js';

function requestPath(
  migrationId: string,
  projectName: string,
  backups: ServerBackups,
): string {
  assertProjectName(projectName, 'a backup request file');
  return serverBackupsFile(
    migrationId,
    backups,
    `${projectName}.requested.json`,
  );
}

/**
 * When this run asked you for the server's backups. One in S3 from before then
 * is an earlier run's: a server started over must not be restored from its
 * full backup, and no restore may end at its final log backup.
 */
export async function saveBackupRequest(
  migrationId: string,
  projectName: string,
  backups: ServerBackups,
  requestedAt: Date,
): Promise<void> {
  await writeJsonFile(requestPath(migrationId, projectName, backups), {
    requestedAt: requestedAt.toISOString(),
  });
}

export async function loadBackupRequest(
  migrationId: string,
  projectName: string,
  backups: ServerBackups,
): Promise<Date | undefined> {
  const request = await readJsonFile<{ requestedAt: string }>(
    requestPath(migrationId, projectName, backups),
  );
  return request ? new Date(request.requestedAt) : undefined;
}
