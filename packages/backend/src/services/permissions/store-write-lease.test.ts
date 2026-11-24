/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Regression: a store must pick up the write lease being acquired.
 *
 * On shared storage a replacement instance serves reads for a minute or more
 * before it can take the write lease. The stores used to memoise their database
 * handle on first use, so one that resolved during that window captured a
 * **read-only** connection and kept it for the life of the process — every
 * write then failed with `SQLITE_READONLY` even though the instance had become
 * the writer and the health check said so.
 *
 * That is not hypothetical: on a deployed instance it produced 36 consecutive
 * `[RegistryStep] Failed to ingest step inventory … attempt to write a readonly
 * database` failures after a deploy, and failed an end-to-end assessment whose
 * UI state silently never persisted.
 */

let tmpDir: string;

type StoreModules = typeof import('../sqlite/write-lease.js') &
  typeof import('./db.js') &
  typeof import('./permission-store.js');
/** Held so `afterEach` releases the lease even when an assertion throws. */
let mod: StoreModules | undefined;

async function load(): Promise<StoreModules> {
  vi.resetModules();
  const lease = await import('../sqlite/write-lease.js');
  const db = await import('./db.js');
  const store = await import('./permission-store.js');
  mod = { ...lease, ...db, ...store };
  return mod;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-lease-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
  vi.stubEnv('MAT_INSTANCE_ID', 'i-self');
  // Stubbed explicitly rather than assumed absent: a developer or CI
  // environment that exports MAT_DATA_SHARED would otherwise silently put the
  // local-storage cases into lease mode and fail them on the write.
  vi.stubEnv('MAT_DATA_SHARED', '');
});

afterEach(() => {
  mod?.stopWriteLease();
  mod = undefined;
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/**
 * Create the database at head schema, as the first writer would.
 *
 * `shared` matters: a writer on local storage leaves the file in WAL, and one
 * on shared storage converts it to a rollback journal. The shared-storage
 * cases below need the latter, because that is what a writer on EFS actually
 * produces — seeding them in WAL instead was testing the *migration* state
 * (see the dedicated case for that) rather than steady state.
 */
async function seedDatabaseFile(shared = false): Promise<void> {
  if (!shared) {
    const { openPermissionDatabase } = await load();
    openPermissionDatabase().close();
    return;
  }
  vi.stubEnv('MAT_DATA_SHARED', '1');
  const { openPermissionDatabase, tryAcquireWriteLease, stopWriteLease } =
    await load();
  expect(tryAcquireWriteLease()).toBe(true);
  openPermissionDatabase().close();
  stopWriteLease();
  vi.stubEnv('MAT_DATA_SHARED', '');
}

describe('PermissionStore under the write lease', () => {
  it('writes once the lease is acquired, even though it first ran read-only', async () => {
    await seedDatabaseFile(true);

    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { PermissionStore, tryAcquireWriteLease, stopWriteLease } =
      await load();
    const store = new PermissionStore();

    // The lease-wait window: reads work, writes do not.
    expect(() => store.listUsers()).not.toThrow();
    expect(() => store.upsertUser({ userId: 'before' })).toThrow(/readonly/i);

    // Becoming the writer must make the very next write succeed.
    expect(tryAcquireWriteLease()).toBe(true);

    expect(() => store.upsertUser({ userId: 'after' })).not.toThrow();
    expect(store.listUsers().map((u) => u.user_id)).toContain('after');

    stopWriteLease();
  });

  it('keeps serving reads while it cannot write', async () => {
    await seedDatabaseFile(true);

    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { PermissionStore, stopWriteLease } = await load();
    const store = new PermissionStore();

    // This is what keeps a replacement instance useful during a deploy, and what
    // stops the health check from deadlocking the rollout.
    expect(store.listUsers()).toEqual([]);

    stopWriteLease();
  });

  // The ebs -> efs migration state: the file was last written by an instance on
  // local storage, so it is in WAL. A second instance must not *read* it from
  // shared storage — WAL locks through a `-shm` index that needs a coherent
  // mmap, which NFS does not provide between clients, so a reader can see a
  // torn view rather than an error. The refusal has to be transient, though,
  // because the writer converts the file on its next writable open and this is
  // exactly the migration this change exists to enable.
  it('refuses to read a WAL file on shared storage, then succeeds once a writer converts it', async () => {
    await seedDatabaseFile(); // local storage: leaves the file in WAL

    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { PermissionStore, tryAcquireWriteLease, stopWriteLease } =
      await load();
    const store = new PermissionStore();

    // No lease, so the open is read-only, and the file is still WAL.
    expect(() => store.listUsers()).toThrow(/WAL mode/i);

    // Becoming the writer converts it; reads then work.
    expect(tryAcquireWriteLease()).toBe(true);
    expect(() => store.upsertUser({ userId: 'converted' })).not.toThrow();
    expect(store.listUsers().map((u) => u.user_id)).toContain('converted');

    stopWriteLease();
  });

  it('writes normally on local storage, with no lease involved', async () => {
    const { PermissionStore } = await load();
    const store = new PermissionStore();

    expect(() => store.upsertUser({ userId: 'local' })).not.toThrow();
    expect(store.listUsers().map((u) => u.user_id)).toContain('local');
  });

  // An injected handle is the test seam; it must keep being honoured exactly.
  it('uses an injected database when one is given', async () => {
    const { PermissionStore, openPermissionDatabase } = await load();
    const injected = openPermissionDatabase(':memory:');
    const store = new PermissionStore(injected);

    store.upsertUser({ userId: 'injected' });

    expect(store.listUsers().map((u) => u.user_id)).toEqual(['injected']);
    injected.close();
  });
});
