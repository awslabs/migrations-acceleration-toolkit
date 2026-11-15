/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { vi } from 'vitest';
import {
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';

interface IObjectVersion {
  readonly sizeBytes: number;
  readonly at: number;
  /** For a log backup, the LSN it ends at, which RDS reads from it. */
  readonly lastLsn?: bigint;
}

interface IUpload {
  readonly key: string;
  readonly id: string;
  readonly startedAt: number;
  readonly until: number;
}

/** A bucket whose objects and uploads each show from the time they are given. */
export class FakeBucket {
  private readonly versions = new Map<string, IObjectVersion[]>();
  private readonly uploads: IUpload[] = [];

  constructor(
    readonly name: string,
    readonly pageSize = 1000,
  ) {}

  /** The object reaches S3 at `at`, replacing any earlier copy from then on. */
  put(
    key: string,
    {
      sizeBytes = 1,
      at = Date.now(),
      lastLsn,
    }: { sizeBytes?: number; at?: number; lastLsn?: bigint } = {},
  ): void {
    this.versions.set(key, [
      ...(this.versions.get(key) ?? []),
      { sizeBytes, at, lastLsn },
    ]);
  }

  fullBackup(
    databaseName: string,
    {
      stripes = 4,
      ...object
    }: { stripes?: number; sizeBytes?: number; at?: number } = {},
  ): void {
    for (let stripe = 1; stripe <= stripes; stripe++) {
      this.put(`${databaseName}/full/${databaseName}_${stripe}.bak`, object);
    }
  }

  log(
    databaseName: string,
    fileName: string,
    object: { lastLsn?: bigint; at?: number } = {},
  ): void {
    this.put(`${databaseName}/logs/${fileName}`, object);
  }

  /** A multipart upload of the key, which S3 lists from `startedAt` until it completes at `until`. */
  upload(
    key: string,
    { startedAt = Date.now(), until }: { startedAt?: number; until: number },
  ): void {
    this.uploads.push({
      key,
      id: `upload-${this.uploads.length + 1}`,
      startedAt,
      until,
    });
  }

  object(key: string): IObjectVersion | undefined {
    return this.versions
      .get(key)
      ?.filter((version) => version.at <= Date.now())
      .at(-1);
  }

  list(prefix = ''): Array<[key: string, object: IObjectVersion]> {
    return [...this.versions.keys()]
      .filter((key) => key.startsWith(prefix))
      .sort()
      .flatMap((key) => {
        const object = this.object(key);
        return object ? [[key, object] as [string, IObjectVersion]] : [];
      });
  }

  uploadsInProgress(prefix: string): IUpload[] {
    return this.uploads.filter(
      ({ key, startedAt, until }) =>
        key.startsWith(prefix) && startedAt <= Date.now() && Date.now() < until,
    );
  }
}

const buckets = new Map<string, FakeBucket>();

export function fakeBucket(name: string, pageSize?: number): FakeBucket {
  const bucket = buckets.get(name) ?? new FakeBucket(name, pageSize);
  buckets.set(name, bucket);
  return bucket;
}

/** Answers every S3 client from the fake buckets, until the spy is restored. */
export function fakeS3(): void {
  buckets.clear();
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (
    command: ListObjectsV2Command | ListMultipartUploadsCommand,
  ) => {
    const bucket = buckets.get(command.input.Bucket ?? '');
    if (!bucket) {
      throw Object.assign(new Error('The specified bucket does not exist'), {
        name: 'NoSuchBucket',
      });
    }
    const prefix = command.input.Prefix ?? '';
    if (command instanceof ListMultipartUploadsCommand) {
      const uploads = bucket.uploadsInProgress(prefix);
      const start = Number(command.input.KeyMarker ?? 0);
      const end = start + bucket.pageSize;
      return {
        Uploads: uploads.slice(start, end).map(({ key, id, startedAt }) => ({
          Key: key,
          UploadId: id,
          Initiated: new Date(startedAt),
        })),
        IsTruncated: end < uploads.length,
        ...(end < uploads.length
          ? { NextKeyMarker: String(end), NextUploadIdMarker: '' }
          : {}),
      };
    }
    if (!(command instanceof ListObjectsV2Command)) {
      throw new Error('The fake S3 only lists objects and uploads.');
    }
    const objects = bucket.list(prefix);
    const start = Number(command.input.ContinuationToken ?? 0);
    const end = start + bucket.pageSize;
    return {
      Contents: objects.slice(start, end).map(([key, object]) => ({
        Key: key,
        Size: object.sizeBytes,
        LastModified: new Date(object.at),
      })),
      NextContinuationToken: end < objects.length ? String(end) : undefined,
    };
  }) as never);
}
