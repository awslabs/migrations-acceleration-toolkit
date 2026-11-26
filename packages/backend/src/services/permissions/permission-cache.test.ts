/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PermissionStore } from './permission-store.js';
import { openPermissionDatabase } from './db.js';
import {
  ALICE,
  MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from './test-support.js';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Move the clock past the cache's `data_version` check interval. */
function fiveSecondsLater() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 5_000);
}

const alice = { userId: ALICE, migrationId: MIGRATION };

describe('permissionsForUser cache', () => {
  it('answers a repeated lookup without preparing another statement', () => {
    const viewer = harness.migrationRole('Viewer', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: viewer.id });
    const first = harness.store.permissionsForUser(alice);

    const prepare = vi.spyOn(harness.db, 'prepare');
    const second = harness.store.permissionsForUser(alice);

    expect(second).toStrictEqual(first);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('checks data_version at most once per interval', () => {
    const pragma = vi.spyOn(harness.db, 'pragma');
    harness.store.permissionsForUser(alice);
    harness.store.permissionsForUser(alice);
    harness.store.permissionsForUser({ userId: ALICE });
    expect(pragma).toHaveBeenCalledTimes(1);

    fiveSecondsLater();
    harness.store.permissionsForUser(alice);
    expect(pragma).toHaveBeenCalledTimes(2);
  });

  it('forgets when a role changes through this store', () => {
    const viewer = harness.migrationRole('Viewer', ['migration:details.view']);
    const noter = harness.migrationRole('Noter', ['migration:note.write']);
    harness.store.assignUserRole({ userId: ALICE, roleId: viewer.id });
    expect(harness.store.permissionsForUser(alice)).toStrictEqual(
      new Set(['migration:details.view']),
    );

    harness.store.assignUserRole({ userId: ALICE, roleId: noter.id });
    expect(harness.store.permissionsForUser(alice)).toStrictEqual(
      new Set(['migration:details.view', 'migration:note.write']),
    );

    harness.store.revokeUserRole({ userId: ALICE, roleId: viewer.id });
    expect(harness.store.permissionsForUser(alice)).toStrictEqual(
      new Set(['migration:note.write']),
    );
  });

  it('is not emptied by the per-request user directory write', () => {
    const viewer = harness.migrationRole('Viewer', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: viewer.id });
    harness.store.permissionsForUser(alice);

    harness.store.upsertUser({ userId: ALICE, email: 'alice@example.com' });

    const prepare = vi.spyOn(harness.db, 'prepare');
    harness.store.permissionsForUser(alice);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('hands out a copy, so a caller adding to it does not change later answers', () => {
    const viewer = harness.migrationRole('Viewer', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: viewer.id });

    harness.store.permissionsForUser(alice).add('migration:*');

    expect(harness.store.permissionsForUser(alice)).toStrictEqual(
      new Set(['migration:details.view']),
    );
  });

  it('sees a commit from another connection once the check interval has passed', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'permission-cache-'));
    vi.stubEnv('MAT_DATA_SHARED', '');
    const file = path.join(tmpDir, 'permissions.db');
    const readerDb = openPermissionDatabase(file);
    const writerDb = openPermissionDatabase(file);
    const reader = new PermissionStore(readerDb);
    const writer = new PermissionStore(writerDb);
    try {
      const viewer = writer.createRole({
        name: 'Viewer',
        scope: 'migration',
        migrationId: MIGRATION,
        source: 'custom',
        permissions: ['migration:details.view'],
      });
      expect(reader.permissionsForUser(alice)).toStrictEqual(new Set());

      writer.assignUserRole({ userId: ALICE, roleId: viewer.id });

      // Within the interval the reader trusts its cache: `data_version` is a
      // lock and a header read on NFS, so it is not consulted on every call.
      expect(reader.permissionsForUser(alice)).toStrictEqual(new Set());

      fiveSecondsLater();
      expect(reader.permissionsForUser(alice)).toStrictEqual(
        new Set(['migration:details.view']),
      );
    } finally {
      readerDb.close();
      writerDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
