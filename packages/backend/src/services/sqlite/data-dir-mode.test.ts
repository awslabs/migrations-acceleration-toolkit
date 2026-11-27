/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

/** `MAT_DATA_DIR` is read at module load, so import fresh per test. */
async function loadModule() {
  vi.resetModules();
  return import('./data-dir-mode.js');
}

/** A `/proc/self/mountinfo` line in the real format. */
function mountInfoLine(
  mountPoint: string,
  fsType: string,
  superOptions: string,
): string {
  return `36 35 0:33 / ${mountPoint} rw,relatime shared:1 - ${fsType} 127.0.0.1:/ ${superOptions}`;
}

function writeMountInfo(lines: string[]): string {
  const file = path.join(tmpDir, 'mountinfo');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

beforeEach(() => {
  tmpDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'data-dir-mode-')),
  );
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
  // Cleared explicitly: the local-mode cases would otherwise read the ambient
  // environment and fail wherever MAT_DATA_SHARED=1 happens to be exported.
  vi.stubEnv('MAT_DATA_SHARED', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('dataDirMode', () => {
  it('is local unless the infrastructure says the data directory is shared', async () => {
    const { dataDirMode } = await loadModule();
    expect(dataDirMode()).toBe('local');
  });

  it('is shared when MAT_DATA_SHARED=1', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { dataDirMode } = await loadModule();
    expect(dataDirMode()).toBe('shared');
  });

  // Anything other than an explicit "1" must not be read as shared: guessing
  // wrong in this direction is what corrupts the database.
  it('treats the off and unset spellings as local', async () => {
    // Stubbed *before* each load: stubbing after it would leave every iteration
    // reading whatever the first load saw, and none of these inputs would
    // actually be exercised.
    for (const value of ['0', 'false', 'no', 'off', 'local', '']) {
      vi.stubEnv('MAT_DATA_SHARED', value);
      const { dataDirMode } = await loadModule();
      expect(dataDirMode(), `MAT_DATA_SHARED=${JSON.stringify(value)}`).toBe(
        'local',
      );
    }
  });

  // A hand-set `true` used to mean *local*, i.e. WAL on EFS — the exact
  // configuration that corrupted permissions.db. The obvious synonyms are
  // accepted so a plausible spelling cannot select the dangerous mode.
  it('accepts the obvious on spellings as shared', async () => {
    for (const value of [
      '1',
      'true',
      'TRUE',
      'yes',
      'on',
      'shared',
      'efs',
      ' 1 ',
    ]) {
      vi.stubEnv('MAT_DATA_SHARED', value);
      const { dataDirMode } = await loadModule();
      expect(dataDirMode(), `MAT_DATA_SHARED=${JSON.stringify(value)}`).toBe(
        'shared',
      );
    }
  });

  // An unrecognised value must resolve to the *safe* mode. A typo like 'ture'
  // selecting local meant WAL with no busy timeout, which on EFS is the
  // configuration that corrupted the permission database — failing open into
  // the case this module exists to prevent. Shared costs a rollback journal on
  // a single instance; local risks corruption on a shared one.
  it('warns, and assumes shared, on an unrecognised value', async () => {
    vi.stubEnv('MAT_DATA_SHARED', 'ture');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { dataDirMode } = await loadModule();
      expect(dataDirMode()).toBe('shared');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/not recognised/i);
      // Once per distinct value, not once per call.
      dataDirMode();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('journalModeFor', () => {
  // The whole point of the change: WAL must never be chosen for a file two
  // instances can open, because its -shm index needs a coherent mmap that NFS
  // does not provide between clients.
  it('never chooses WAL on shared storage', async () => {
    const { journalModeFor } = await loadModule();
    expect(journalModeFor('shared')).toBe('TRUNCATE');
    expect(journalModeFor('shared')).not.toMatch(/wal/i);
  });

  it('keeps WAL on local storage', async () => {
    const { journalModeFor } = await loadModule();
    expect(journalModeFor('local')).toBe('WAL');
  });
});

describe('busyTimeoutMsFor', () => {
  it('waits on shared storage, where the lock may belong to another instance', async () => {
    const { busyTimeoutMsFor } = await loadModule();
    expect(busyTimeoutMsFor('shared')).toBeGreaterThan(0);
  });

  it('does not wait on local storage, where contention would be a bug', async () => {
    const { busyTimeoutMsFor } = await loadModule();
    expect(busyTimeoutMsFor('local')).toBe(0);
  });
});

describe('checkMountLocking', () => {
  it('reads nfs4 with local_lock=none as server-mediated locking', async () => {
    const { checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine('/', 'ext4', 'rw'),
      mountInfoLine(
        tmpDir,
        'nfs4',
        'rw,vers=4.1,local_lock=none,addr=127.0.0.1',
      ),
    ]);

    const check = checkMountLocking(tmpDir, file);

    expect(check.fsType).toBe('nfs4');
    expect(check.localLock).toBe('none');
    expect(check.locksAreHostLocal).toBe(false);
  });

  // `/proc/self/mountinfo` is ordered by mount *id*, not by mount order, and
  // ids are reused — so after mount churn a hidden entry can appear after the
  // visible one and there is no way to tell them apart here. The check must
  // therefore take the worst verdict among entries sharing the mount point:
  // ordering the dangerous one first would previously have let the guard pass.
  it.each([
    ['dangerous entry listed first', true],
    ['dangerous entry listed last', false],
  ])(
    'detects host-local locking whatever the mountinfo order (%s)',
    async (_label, dangerousFirst) => {
      const { checkMountLocking } = await loadModule();
      const safe = mountInfoLine(
        tmpDir,
        'nfs4',
        'rw,vers=4.1,local_lock=none,addr=127.0.0.1',
      );
      const dangerous = mountInfoLine(
        tmpDir,
        'nfs4',
        'rw,vers=4.1,local_lock=all,addr=127.0.0.1',
      );
      const file = writeMountInfo([
        mountInfoLine('/', 'ext4', 'rw'),
        ...(dangerousFirst ? [dangerous, safe] : [safe, dangerous]),
      ]);

      const check = checkMountLocking(tmpDir, file);

      expect(check.locksAreHostLocal).toBe(true);
      expect(check.localLock).toBe('all');
      // And it says the mount point is ambiguous, so the operator is not left
      // wondering why these options do not match `mount` output.
      expect(check.detail).toMatch(/2 mount entries share this mount point/);
    },
  );

  // The configuration that would make the lease silently useless.
  it.each(['all', 'flock', 'posix'])(
    'flags local_lock=%s as host-local locking',
    async (value) => {
      const { checkMountLocking } = await loadModule();
      const file = writeMountInfo([
        mountInfoLine(tmpDir, 'nfs4', `rw,vers=4.1,local_lock=${value}`),
      ]);

      expect(checkMountLocking(tmpDir, file).locksAreHostLocal).toBe(true);
    },
  );

  // Both orders, because with '/' listed first an implementation that simply
  // returned the last match — or the first prefix match — would pass while
  // doing no longest-prefix selection at all. A regression that picked '/' over
  // the NFS mount would then go unnoticed, and the lock guard with it.
  it.each([
    ['root first', ['/', 'specific'] as const],
    ['specific first', ['specific', '/'] as const],
  ])('picks the most specific mount (%s)', async (_name, order) => {
    const { checkMountLocking } = await loadModule();
    const lines = order.map((which) =>
      which === '/'
        ? mountInfoLine('/', 'ext4', 'rw')
        : mountInfoLine(tmpDir, 'nfs4', 'rw,local_lock=all'),
    );
    const file = writeMountInfo(lines);

    const check = checkMountLocking(tmpDir, file);

    expect(check.fsType).toBe('nfs4');
    expect(check.locksAreHostLocal).toBe(true);
  });

  // Indeterminate must never read as "host-local": the backend runs in a
  // container where /data is a bind mount, so lookup can legitimately fail, and
  // turning that into a refusal to boot would be an outage from a diagnostic.
  it('stays undecided when mountinfo cannot be read', async () => {
    const { checkMountLocking } = await loadModule();
    const check = checkMountLocking(tmpDir, path.join(tmpDir, 'nope'));

    expect(check.locksAreHostLocal).toBe(false);
    expect(check.fsType).toBeNull();
    expect(check.detail).toContain('could not read');
  });

  it('stays undecided when no mount entry covers the data directory', async () => {
    const { checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine('/somewhere/else', 'nfs4', 'rw'),
    ]);

    expect(checkMountLocking(tmpDir, file).locksAreHostLocal).toBe(false);
  });

  it('does not flag a local filesystem, whatever its options', async () => {
    const { checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine(tmpDir, 'ext4', 'rw,local_lock=all'),
    ]);

    expect(checkMountLocking(tmpDir, file).locksAreHostLocal).toBe(false);
  });
});

describe('assertDataDirIsLockable', () => {
  it('refuses to start shared storage whose locks are host-local', async () => {
    const { assertDataDirIsLockable, checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine(tmpDir, 'nfs4', 'rw,vers=4.1,local_lock=all'),
    ]);

    expect(() =>
      assertDataDirIsLockable('shared', checkMountLocking(tmpDir, file)),
    ).toThrow(/local_lock=none/);
  });

  it('allows shared storage with server-mediated locks', async () => {
    const { assertDataDirIsLockable, checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine(tmpDir, 'nfs4', 'rw,vers=4.1,local_lock=none'),
    ]);

    expect(() =>
      assertDataDirIsLockable('shared', checkMountLocking(tmpDir, file)),
    ).not.toThrow();
  });

  // Local mode is single-writer by construction, so the mount is irrelevant.
  it('ignores the mount entirely on local storage', async () => {
    const { assertDataDirIsLockable, checkMountLocking } = await loadModule();
    const file = writeMountInfo([
      mountInfoLine(tmpDir, 'nfs4', 'rw,local_lock=all'),
    ]);

    expect(() =>
      assertDataDirIsLockable('local', checkMountLocking(tmpDir, file)),
    ).not.toThrow();
  });
});
