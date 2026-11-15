/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { sleep } from '../utils/sleep.js';
import { utcTime } from '../utils/time.js';
import {
  buildAbortUploadCommand,
  buildUploadCommands,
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
  filesNotInBackup,
  listFullBackupObjects,
  listFullBackupUploads,
  reasonForFiles,
  stripesMissingFromS3,
  stripesNotUploaded,
  type IBackupObject,
  type IBackupUpload,
} from './native-backup-layout.js';
import { stripeFileNames } from './native-backup-locations.js';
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
    const reasons = [
      ...notUploaded(objects),
      ...filesNotInBackup(
        server.plan,
        databaseName,
        stripes,
        objects.map((object) => object.fileName),
      ),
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
        `${taken} is not complete in S3 after ${pollWindowHours(attempt)}h: ${reasons.join(' ')} ${uploadAdvice(server.plan, databaseName, underway)}`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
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
): string {
  if (plan.backupTo === 's3') {
    return 'SQL Server writes it to S3 itself, so check that the backup finished.';
  }
  const aborts = stripeFileNames(plan, databaseName).flatMap((stripe) =>
    underway
      .filter((upload) => upload.fileName === stripe)
      .map(({ uploadId }) =>
        buildAbortUploadCommand(plan, databaseName, stripe, uploadId),
      ),
  );
  return withCommands(
    aborts.length > 0
      ? "Check that the upload is running on the source. If it isn't, abort the uploads S3 still lists and run it again:"
      : "Check that the upload is running on the source. If it isn't, run it now:",
    [
      ...aborts,
      ...buildUploadCommands({ ...plan, databaseNames: [databaseName] }).split(
        '\n',
      ),
    ],
  );
}
