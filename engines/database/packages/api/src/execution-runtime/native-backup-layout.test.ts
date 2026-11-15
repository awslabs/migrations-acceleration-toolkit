/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { S3Client } from '@aws-sdk/client-s3';
import { fakeBucket, fakeS3 } from './fake-s3.test-support.js';
import {
  filesNotInBackup,
  listFullBackups,
  listFullBackupUploads,
  listLogBackupObjects,
  stripesNotUploaded,
} from './native-backup-layout.js';

describe('listFullBackups', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('totals the files under each <db>/full/, across pages', async () => {
    fakeS3();
    const bucket = fakeBucket('bucket', 2);
    bucket.put('Sales/full/Sales_01.bak', { sizeBytes: 100 });
    bucket.put('Sales/full/Sales_02.bak', { sizeBytes: 50 });
    bucket.put('Sales/full/', { sizeBytes: 0 });
    bucket.put('Hr/full/Hr.bak', { sizeBytes: 10 });
    bucket.put('Hr/logs/Hr_001.trn', { sizeBytes: 5 });
    bucket.put('readme.txt', { sizeBytes: 1 });

    expect(await listFullBackups(new S3Client({}), 'bucket')).toEqual([
      { databaseName: 'Hr', sizeBytes: 10 },
      { databaseName: 'Sales', sizeBytes: 150 },
    ]);
  });

  it("lists a database's log backups across pages", async () => {
    fakeS3();
    const bucket = fakeBucket('bucket', 2);
    for (const fileName of ['Hr_1.trn', 'Hr_2.trn', 'Hr_3.trn']) {
      bucket.log('Hr', fileName);
    }

    expect(
      (await listLogBackupObjects(new S3Client({}), 'bucket', 'Hr')).map(
        ({ fileName }) => fileName,
      ),
    ).toEqual(['Hr_1.trn', 'Hr_2.trn', 'Hr_3.trn']);
  });

  it("lists a database's full backup uploads in progress across pages", async () => {
    fakeS3();
    const bucket = fakeBucket('bucket', 2);
    for (const stripe of [1, 2, 3]) {
      bucket.upload(`Hr/full/Hr_${stripe}.bak`, { until: Date.now() + 60_000 });
    }

    expect(
      (await listFullBackupUploads(new S3Client({}), 'bucket', 'Hr')).map(
        ({ fileName }) => fileName,
      ),
    ).toEqual(['Hr_1.bak', 'Hr_2.bak', 'Hr_3.bak']);
  });
});

describe('stripesNotUploaded', () => {
  const record = {
    databaseName: 'Sales',
    finishedAt: '2026-10-23T02:00:00Z',
    files: [{ name: 'Sales_1.bak', sizeBytes: 4096 }],
  };
  const object = (
    fileName: string,
    sizeBytes: number,
    lastModified: string,
  ) => ({ fileName, sizeBytes, lastModified: new Date(lastModified) });

  it('names each stripe that is missing, the wrong size, or uploaded too early', () => {
    const reasons = stripesNotUploaded(
      {
        ...record,
        files: [...record.files, { name: 'Sales_2.bak', sizeBytes: 10 }],
      },
      ['Sales_1.bak', 'Sales_2.bak', 'Sales_3.bak'],
      [
        object('Sales_1.bak', 1024, '2026-10-23T02:01:00Z'),
        object('Sales_2.bak', 10, '2026-10-23T01:50:00Z'),
      ],
    );

    expect(reasons).toEqual([
      expect.stringMatching(/^Sales_1\.bak is 1024 bytes in S3 and 4096/),
      expect.stringMatching(/^Sales_2\.bak in S3 was uploaded at .*01:50/),
      expect.stringMatching(/^Sales_3\.bak is still missing/),
    ]);
  });

  it('allows for clock skew only where the source reported the stripe size', () => {
    const uploadedJustBefore = [
      object('Sales_1.bak', 4096, '2026-10-23T01:59:00Z'),
    ];

    expect(
      stripesNotUploaded(record, ['Sales_1.bak'], uploadedJustBefore),
    ).toEqual([]);
    expect(
      stripesNotUploaded(
        { ...record, files: [] },
        ['Sales_1.bak'],
        uploadedJustBefore,
      ),
    ).toEqual([expect.stringMatching(/^Sales_1\.bak in S3 was uploaded at/)]);
  });
});

describe('filesNotInBackup', () => {
  it('names the other files in the full folder, and where to delete them from', () => {
    const stripes = ['Sales_1.bak'];
    const listed = ['Sales_1.bak', 'Sales_9.bak'];

    expect(
      filesNotInBackup(
        { backupTo: 'source-disk', bucketName: 'bucket' },
        'Sales',
        stripes,
        listed,
      ),
    ).toEqual([
      expect.stringMatching(
        /^Sales_9\.bak is in S3 but not part of this backup\. Delete it from its full folder on the source/,
      ),
    ]);
    expect(
      filesNotInBackup(
        { backupTo: 's3', bucketName: 'bucket' },
        'Sales',
        stripes,
        listed,
      ),
    ).toEqual([
      expect.stringContaining('Delete it from s3://bucket/Sales/full'),
    ]);
  });
});
