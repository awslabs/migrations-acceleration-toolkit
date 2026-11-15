/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  ListMultipartUploadsCommand,
  paginateListObjectsV2,
  type ListMultipartUploadsCommandInput,
  type _Object,
  type S3Client,
} from '@aws-sdk/client-s3';
import { utcTime } from '../utils/time.js';
import type { IFullBackupRecord } from './full-backup-store.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { DATABASE_NAME_CHARACTERS } from './tsql-literals.js';
import { oneLine } from '../utils/markdown.js';

export const FULL_BACKUP_FOLDER = 'full';
export const LOG_BACKUP_FOLDER = 'logs';
/** Ends the name of a database's final log backup, which its restore finishes at. */
export const FINAL_LOG_BACKUP_SUFFIX = '_final';
/** A log backup's name holds when it was taken, to the millisecond. */
export const LOG_TIMESTAMP_DIGITS = 17;
/** And the LSN it starts at, a numeric(25,0). */
export const MAX_LSN_DIGITS = 25;
const LOG_BACKUP_NAME_RE = new RegExp(
  `^[${DATABASE_NAME_CHARACTERS}]+_([0-9]{${LOG_TIMESTAMP_DIGITS}})_([0-9]{1,${MAX_LSN_DIGITS}})(${FINAL_LOG_BACKUP_SUFFIX})?\\.trn$`,
);
const BACKUP_TIMESTAMP_RE =
  /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})$/;
const FULL_BACKUP_KEY_RE = new RegExp(
  `^(?<databaseName>[^/]+)/${FULL_BACKUP_FOLDER}/[^/]+$`,
);

function fullBackupArnPrefix(bucketName: string, databaseName: string): string {
  return `arn:aws:s3:::${bucketName}/${databaseName}/${FULL_BACKUP_FOLDER}/`;
}

export function fullBackupArn(
  bucketName: string,
  databaseName: string,
): string {
  return `${fullBackupArnPrefix(bucketName, databaseName)}*`;
}

export function isFullBackupArn(
  arn: string,
  bucketName: string,
  databaseName: string,
): boolean {
  return arn.startsWith(fullBackupArnPrefix(bucketName, databaseName));
}

function logBackupArnPrefix(bucketName: string, databaseName: string): string {
  return `arn:aws:s3:::${bucketName}/${databaseName}/${LOG_BACKUP_FOLDER}/`;
}

export function logBackupArn(
  bucketName: string,
  databaseName: string,
  fileName: string,
): string {
  return `${logBackupArnPrefix(bucketName, databaseName)}${fileName}`;
}

export function logBackupFileName(
  arn: string,
  bucketName: string,
  databaseName: string,
): string | undefined {
  const prefix = logBackupArnPrefix(bucketName, databaseName);
  return arn.startsWith(prefix) ? arn.slice(prefix.length) : undefined;
}

interface ILogBackupName {
  readonly takenAt: string;
  readonly firstLsn: bigint;
  readonly final: boolean;
}

export function parseLogBackupName(
  fileName: string,
): ILogBackupName | undefined {
  const match = LOG_BACKUP_NAME_RE.exec(fileName);
  if (!match) return undefined;
  const [, timestamp, firstLsn, final] = match;
  return {
    takenAt: timestamp.replace(BACKUP_TIMESTAMP_RE, '$1-$2-$3T$4:$5:$6.$7Z'),
    firstLsn: BigInt(firstLsn),
    final: final !== undefined,
  };
}

export function fullBackupUri(
  bucketName: string,
  databaseName: string,
): string {
  return backupUri(bucketName, databaseName, FULL_BACKUP_FOLDER);
}

export function logBackupUri(bucketName: string, databaseName: string): string {
  return backupUri(bucketName, databaseName, LOG_BACKUP_FOLDER);
}

function backupUri(
  bucketName: string,
  databaseName: string,
  folder: string,
): string {
  return `s3://${bucketName}/${databaseName}/${folder}/`;
}

export interface IFullBackup {
  readonly databaseName: string;
  readonly sizeBytes: number;
}

export async function listFullBackups(
  s3: S3Client,
  bucketName: string,
): Promise<IFullBackup[]> {
  const sizeByDatabase = new Map<string, number>();
  for (const object of await listObjects(s3, bucketName)) {
    const databaseName = FULL_BACKUP_KEY_RE.exec(object.Key ?? '')?.groups
      ?.databaseName;
    if (databaseName) {
      sizeByDatabase.set(
        databaseName,
        (sizeByDatabase.get(databaseName) ?? 0) + (object.Size ?? 0),
      );
    }
  }
  return [...sizeByDatabase]
    .map(([databaseName, sizeBytes]) => ({ databaseName, sizeBytes }))
    .sort((a, b) => a.databaseName.localeCompare(b.databaseName));
}

export interface IBackupObject {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly lastModified: Date;
}

/** How far apart the clocks of MAT, S3 and the source may be. */
export const CLOCK_SKEW_MS = 5 * 60_000;

export async function listFullBackupObjects(
  s3: S3Client,
  bucketName: string,
  databaseName: string,
): Promise<IBackupObject[]> {
  return listFolder(s3, bucketName, databaseName, FULL_BACKUP_FOLDER);
}

/** An upload in parts S3 has not completed, which it lists until it does or is aborted. */
export interface IBackupUpload {
  readonly fileName: string;
  readonly uploadId: string;
  readonly startedAt: Date;
}

/** The files of a database's full backup still being uploaded to S3. */
export async function listFullBackupUploads(
  s3: S3Client,
  bucketName: string,
  databaseName: string,
): Promise<IBackupUpload[]> {
  const prefix = `${databaseName}/${FULL_BACKUP_FOLDER}/`;
  const uploads: IBackupUpload[] = [];
  let next: Pick<
    ListMultipartUploadsCommandInput,
    'KeyMarker' | 'UploadIdMarker'
  > = {};
  for (;;) {
    const page = await s3.send(
      new ListMultipartUploadsCommand({
        Bucket: bucketName,
        Prefix: prefix,
        ...next,
      }),
    );
    for (const { Key, UploadId, Initiated } of page.Uploads ?? []) {
      if (Key && UploadId && Initiated) {
        uploads.push({
          fileName: Key.slice(prefix.length),
          uploadId: UploadId,
          startedAt: Initiated,
        });
      }
    }
    if (!page.IsTruncated) return uploads;
    next = {
      KeyMarker: page.NextKeyMarker,
      UploadIdMarker: page.NextUploadIdMarker,
    };
  }
}

export async function listLogBackupObjects(
  s3: S3Client,
  bucketName: string,
  databaseName: string,
): Promise<IBackupObject[]> {
  return listFolder(s3, bucketName, databaseName, LOG_BACKUP_FOLDER);
}

async function listFolder(
  s3: S3Client,
  bucketName: string,
  databaseName: string,
  folder: string,
): Promise<IBackupObject[]> {
  const prefix = `${databaseName}/${folder}/`;
  const objects: IBackupObject[] = [];
  for (const object of await listObjects(s3, bucketName, prefix)) {
    const fileName = (object.Key ?? '').slice(prefix.length);
    if (fileName && !fileName.includes('/')) {
      objects.push({
        fileName,
        sizeBytes: object.Size ?? 0,
        lastModified: object.LastModified ?? new Date(0),
      });
    }
  }
  return objects;
}

async function listObjects(
  s3: S3Client,
  bucketName: string,
  prefix?: string,
): Promise<_Object[]> {
  const objects: _Object[] = [];
  for await (const page of paginateListObjectsV2(
    { client: s3 },
    { Bucket: bucketName, Prefix: prefix },
  )) {
    objects.push(...(page.Contents ?? []));
  }
  return objects;
}

/**
 * Why the stripes in S3 are not yet the full backup MAT took; empty when they
 * are. A stripe is complete when it has the size it has on the source and was
 * uploaded after the backup finished, give or take the difference between the
 * source's clock and S3's. Without the sizes there is no allowance: S3 dates a
 * multipart upload from when it started, so one that began before the backup
 * finished may have copied a half-written file.
 */
export function stripesNotUploaded(
  record: IFullBackupRecord,
  expectedFileNames: string[],
  objects: IBackupObject[],
): string[] {
  const finishedAt = Date.parse(record.finishedAt);
  const listed = objects.map((object) => object.fileName);
  return [
    ...expectedFileNames.flatMap((fileName) => {
      const object = objects.find(
        (candidate) => candidate.fileName === fileName,
      );
      if (!object) return [];
      const file = record.files.find(
        (candidate) => candidate.name === fileName,
      );
      if (file && object.sizeBytes !== file.sizeBytes) {
        return [
          `${fileName} is ${object.sizeBytes} bytes in S3 and ${file.sizeBytes} on the source.`,
        ];
      }
      const allowance = file ? CLOCK_SKEW_MS : 0;
      if (object.lastModified.getTime() < finishedAt - allowance) {
        return [
          `${fileName} in S3 was uploaded at ${utcTime(object.lastModified)}, before the backup finished at ${utcTime(record.finishedAt)}.`,
        ];
      }
      return [];
    }),
    ...stripesMissingFromS3(expectedFileNames, listed),
  ];
}

/** RDS restores every file in a database's full folder as one backup, so any other there spoils it. */
export function filesNotInBackup(
  { backupTo, bucketName }: Pick<IServerBackupPlan, 'backupTo' | 'bucketName'>,
  databaseName: string,
  expectedFileNames: readonly string[],
  listed: readonly string[],
): string[] {
  const unexpected = listed.filter(
    (fileName) => !expectedFileNames.includes(fileName),
  );
  const them = unexpected.length === 1 ? 'it' : 'them';
  return reasonForFiles(
    unexpected,
    backupTo === 's3'
      ? `in S3 but not part of this backup. Delete ${them} from ${fullBackupUri(bucketName, databaseName)}.`
      : `in S3 but not part of this backup. Delete ${them} from its full folder on the source, and the upload removes ${them} from S3.`,
  );
}

export function stripesMissingFromS3(
  stripes: readonly string[],
  listed: readonly string[],
): string[] {
  return reasonForFiles(
    stripes.filter((fileName) => !listed.includes(fileName)),
    'still missing.',
    stripes,
  );
}

/**
 * "A is …", "A, B are …", or "All its N stripes are …" when they are every
 * one of `stripes`: files with the same problem share one reason.
 */
export function reasonForFiles(
  fileNames: readonly string[],
  predicate: string,
  stripes: readonly string[] = [],
): string[] {
  if (fileNames.length === 0) return [];
  if (stripes.length > 1 && fileNames.length === stripes.length) {
    return [`All its ${stripes.length} stripes are ${predicate}`];
  }
  return [
    `${fileNames.map(oneLine).join(', ')} ${fileNames.length === 1 ? 'is' : 'are'} ${predicate}`,
  ];
}
