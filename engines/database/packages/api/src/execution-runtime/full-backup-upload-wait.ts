/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { sleep } from '../utils/sleep.js';
import { utcTime } from '../utils/time.js';
import {
  buildAbortUploadCommand,
  buildFullFolderFileRemovalCommand,
  buildUploadCommands,
  fitsInQuotes,
  uploadIntervalMinutes,
} from './backup-upload-commands.js';
import { withCommands } from './failure-markdown.js';
import {
  recordedBytes,
  recordOf,
  type IFullBackupRecord,
} from './full-backup-store.js';
import {
  CLOCK_SKEW_MS,
  FULL_BACKUP_FOLDER,
  fullBackupUri,
  listFullBackupObjects,
  listFullBackupUploads,
  reasonForFiles,
  stripesMissingFromS3,
  stripesNotUploaded,
  type IBackupObject,
  type IBackupUpload,
} from './native-backup-layout.js';
import {
  localBackupFolder,
  pathSeparator,
  stripeFileNames,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  exportPollAttempts,
  importPollAttempts,
  POLL_INTERVAL_MS,
  pollWindowHours,
} from './poll-window.js';
import type { IRdsTarget } from './rds-target.js';
import type {
  IDatabaseRestoreProgress,
  ReportProgress,
} from './sqlserver-wave-progress.js';

/** A server whose full backups MAT waits to reach S3 before restoring them. */
export interface IServerOfUploads {
  readonly target: IRdsTarget;
  readonly plan: IServerBackupPlan;
  readonly matBackups: Record<string, IFullBackupRecord>;
  /** When this run asked you for the full backups, for those MAT does not take. */
  readonly backupsRequestedAt: Date | undefined;
}

/**
 * The upload may still be running, or may have copied a stripe before the
 * backup finished writing it; RDS would restore whatever is there. Once it is
 * complete, the size of what RDS restores.
 */
export async function waitForUpload(
  server: IServerOfUploads,
  databaseName: string,
  report: ReportProgress<IDatabaseRestoreProgress>,
): Promise<number> {
  const matBackup = recordOf(server.matBackups, databaseName);
  const stripes = stripeFileNames(server.plan, databaseName);
  const settleMs = matBackup ? 0 : uploadSettleMs(server.plan);
  const notUploaded = matBackup
    ? (objects: IBackupObject[]) =>
        stripesNotUploaded(
          matBackup,
          stripeFileNames(server.plan, databaseName),
          objects,
        )
    : stripesStillChanging(
        server.plan,
        databaseName,
        settleMs,
        server.backupsRequestedAt,
      );
  // The upload's own window, and then the time its last change takes to settle.
  // S3 shows a stripe's size only once its upload is done, so a backup MAT did
  // not take gets as long as MAT gives its own backup of the server.
  const maxAttempts =
    (matBackup
      ? importPollAttempts(recordedBytes(matBackup))
      : exportPollAttempts(server.target.record.storageUsedGb)) +
    Math.ceil(settleMs / POLL_INTERVAL_MS);
  for (let attempt = 1; ; attempt++) {
    const { s3, bucketName } = server.target;
    const objects = await listFullBackupObjects(s3, bucketName, databaseName);
    const underway =
      settleMs > 0
        ? uploadsUnderway(
            await listFullBackupUploads(s3, bucketName, databaseName),
            stripeFileNames(server.plan, databaseName),
            objects,
            server.backupsRequestedAt,
          )
        : [];
    const others = filesNotInBackup(stripes, objects);
    const reasons = [
      ...notUploaded(objects),
      ...notInBackupReasons(server.plan, databaseName, others),
      ...underway.map(
        ({ fileName, startedAt }) =>
          `${fileName} has been uploading to S3 since ${utcTime(startedAt)}.`,
      ),
    ];
    if (reasons.length === 0) {
      return objects
        .filter((object) => stripes.includes(object.fileName))
        .reduce((total, object) => total + object.sizeBytes, 0);
    }
    report({ stage: 'waiting-for-backup', note: reasons.join(' ') });
    if (attempt >= maxAttempts) {
      const taken = matBackup
        ? `MAT's full backup from ${utcTime(matBackup.finishedAt)}`
        : 'Its full backup';
      throw new Error(
        `${taken} is not complete in S3 after ${pollWindowHours(attempt)}h: ${reasons.join(' ')} ${uploadAdvice(server.plan, databaseName, underway, others)}`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

function filesNotInBackup(
  stripes: readonly string[],
  objects: IBackupObject[],
): string[] {
  return objects
    .map((object) => object.fileName)
    .filter((fileName) => !stripes.includes(fileName));
}

/** RDS restores every file in a database's full folder as one backup, so any other there spoils it. */
function notInBackupReasons(
  plan: IServerBackupPlan,
  databaseName: string,
  others: string[],
): string[] {
  const them = others.length === 1 ? 'it' : 'them';
  const fromS3 = `delete ${them} from ${fullBackupUri(plan.bucketName, databaseName)}`;
  return reasonForFiles(
    others,
    plan.backupTo === 's3'
      ? `in S3 but not part of this backup, and RDS restores every file in the folder as one backup. ${capitalized(fromS3)}.`
      : `in S3 but not part of this backup, and RDS restores every file in the folder as one backup. Move ${them} out of ${localFullFolder(plan, databaseName)} on the source first, or the upload copies ${them} back, then ${fromS3}.`,
  );
}

function localFullFolder(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  return localBackupFolder(plan.backupFolder, databaseName, FULL_BACKUP_FOLDER);
}

/**
 * Without MAT's record of the backup, a stripe from the source's disk is done
 * once it has not changed in S3 for as long as the upload takes to come round
 * again.
 */
function uploadSettleMs(plan: IServerBackupPlan): number {
  return plan.backupTo === 's3' ? 0 : uploadIntervalMinutes(plan) * 60_000;
}

function stripesStillChanging(
  plan: IServerBackupPlan,
  databaseName: string,
  settleMs: number,
  requestedAt: Date | undefined,
): (objects: IBackupObject[]) => string[] {
  const expected = stripeFileNames(plan, databaseName);
  const copiesFromEarlierRun = (objects: IBackupObject[]): string[] => {
    if (!requestedAt) return [];
    // MAT's clock and S3's may differ by a little.
    const earlier = objects.filter(
      (object) =>
        expected.includes(object.fileName) &&
        object.lastModified.getTime() < requestedAt.getTime() - CLOCK_SKEW_MS,
    );
    return reasonForFiles(
      earlier.map((stripe) => stripe.fileName),
      `in S3 from before this run asked for the backup, at ${utcTime(requestedAt)}.`,
      expected,
    );
  };
  let seen = '';
  let seenSince = 0;
  return (objects) => {
    const missing = [
      ...stripesMissingFromS3(
        expected,
        objects.map((o) => o.fileName),
      ),
      ...copiesFromEarlierRun(objects),
    ];
    if (missing.length > 0) return missing;
    const listing = JSON.stringify(
      objects.map((o) => [o.fileName, o.sizeBytes, o.lastModified.getTime()]),
    );
    if (listing !== seen) {
      seen = listing;
      seenSince = Date.now();
    }
    const settledAt = seenSince + settleMs;
    return Date.now() < settledAt
      ? [
          `It is in S3. MAT restores it once it has stayed unchanged for ${settleMs / 60_000} minutes, at ${utcTime(settledAt)}.`,
        ]
      : [];
  };
}

/**
 * S3 lists a stripe's earlier copy until the upload of the next one finishes,
 * which can take longer than the upload interval. One started before this run
 * asked for the backup, or before the copy S3 lists, was left behind by an
 * upload that stopped, which the bucket aborts after a day. Only the backup's
 * own stripes count.
 */
function uploadsUnderway(
  uploads: IBackupUpload[],
  stripes: string[],
  objects: IBackupObject[],
  requestedAt: Date | undefined,
): IBackupUpload[] {
  return uploads.filter(({ fileName, startedAt }) => {
    if (!stripes.includes(fileName)) return false;
    // S3 dates a stripe uploaded in parts from when its upload started.
    const listed = objects.find((object) => object.fileName === fileName);
    if (listed && listed.lastModified > startedAt) return false;
    return (
      requestedAt === undefined ||
      startedAt.getTime() >= requestedAt.getTime() - CLOCK_SKEW_MS
    );
  });
}

function uploadAdvice(
  plan: IServerBackupPlan,
  databaseName: string,
  underway: IBackupUpload[],
  others: string[],
): string {
  const removals = removalBlock(plan, databaseName, others);
  if (plan.backupTo === 's3') {
    return [
      'SQL Server writes the backup to S3 itself, so check that it finished.',
      ...(removals ? [removals] : []),
    ].join(' ');
  }
  const aborts = stripeFileNames(plan, databaseName).flatMap((stripe) =>
    underway
      .filter((upload) => upload.fileName === stripe)
      .map(({ uploadId }) =>
        buildAbortUploadCommand(plan, databaseName, stripe, uploadId),
      ),
  );
  const rerun =
    aborts.length > 0
      ? 'abort the uploads S3 still lists and run it again'
      : 'run it';
  const shell =
    pathSeparator(plan.backupFolder) === '\\' ? 'a Command Prompt' : 'a shell';
  const check = `check that the upload is running on the source. If it isn't, ${rerun} there, as the user it runs as, in ${shell}:`;
  const files = others.length === 1 ? 'that file is' : 'those files are';
  const uploads = withCommands(
    others.length > 0
      ? `Only once ${files} out of ${localFullFolder(plan, databaseName)} and gone from S3, ${check}`
      : capitalized(check),
    [
      ...aborts,
      ...buildUploadCommands({ ...plan, databaseNames: [databaseName] }).split(
        '\n',
      ),
    ],
  );
  return removals ? `${removals}\n\n${uploads}` : uploads;
}

/** Nothing when no file's name fits in a command. */
function removalBlock(
  plan: IServerBackupPlan,
  databaseName: string,
  others: string[],
): string | undefined {
  const named = others.filter(fitsInQuotes);
  if (named.length === 0) return undefined;
  const removed =
    named.length < others.length
      ? `the ${named.length === 1 ? 'one whose name fits' : 'ones whose names fit'} in a command`
      : others.length === 1
        ? 'it'
        : 'them';
  return withCommands(
    `In a bash or zsh terminal, or AWS CloudShell, with credentials for the target account, ${named.length === 1 ? 'this deletes' : 'these delete'} ${removed} from S3:`,
    named.map((fileName) =>
      buildFullFolderFileRemovalCommand(plan, databaseName, fileName),
    ),
  );
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
