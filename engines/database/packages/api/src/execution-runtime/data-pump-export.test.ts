/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IMigrationExecutionSettings } from '../schema/execution-settings.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

let record: IInventoryRecord;
function useRecord(value: IInventoryRecord): void {
  record = value;
}
vi.mock('./resolve-record.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resolve-record.js')>()),
  // Real implementation — Export's SCHEMA_EXPR must come from the record's
  // migrationSchemas, not from dbIdentifier.
  resolveMigrationSchemas: (record: { migrationSchemas?: string[] }) => {
    const schemas = (record.migrationSchemas ?? [])
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (schemas.length === 0) throw new Error('no migrationSchemas');
    return schemas;
  },
  // Real implementation — the dump format must be pinned to the Target's
  // version, or the Import fails one task later with an opaque ORA-39001.
  resolveTargetOracleVersion: (record: { recTargetVersion?: number }) =>
    record.recTargetVersion ?? 19,
}));

const { mockLoadExecutionSettings, mockLoadOrCreateExternalId } = vi.hoisted(
  () => ({
    mockLoadExecutionSettings: vi.fn(),
    mockLoadOrCreateExternalId: vi.fn(),
  }),
);
vi.mock('../procedures/inventory-io.js', () => ({
  loadExecutionSettings: mockLoadExecutionSettings,
  loadOrCreateExternalId: mockLoadOrCreateExternalId,
}));

const { mockAssumeExecutorRole } = vi.hoisted(() => ({
  mockAssumeExecutorRole: vi.fn(),
}));
vi.mock('./executor-credentials.js', () => ({
  assumeExecutorRole: mockAssumeExecutorRole,
}));

const { mockGetOracleSourceDbSecret } = vi.hoisted(() => ({
  mockGetOracleSourceDbSecret: vi.fn(),
}));
vi.mock('./source-db-secret.js', () => ({
  getOracleSourceDbSecret: mockGetOracleSourceDbSecret,
}));

const { mockRunSqlInline } = vi.hoisted(() => ({
  mockRunSqlInline: vi.fn(),
}));
vi.mock('../oracle-collector/sqlplus-executor.js', () => ({
  runSqlInline: mockRunSqlInline,
  buildConnectString: (
    username: string,
    password: string,
    host: string,
    port: number,
    connectType: string,
    connectValue: string,
  ) => `${username}/${password}@${host}:${port}/${connectValue}:${connectType}`,
}));

const { mockSaveExportScn, mockLoadExportScn } = vi.hoisted(() => ({
  mockSaveExportScn: vi.fn(),
  mockLoadExportScn: vi.fn(),
}));
vi.mock('./scn-store.js', () => ({
  saveExportScn: mockSaveExportScn,
  loadExportScn: mockLoadExportScn,
}));

const { mockS3Send } = vi.hoisted(() => ({ mockS3Send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn().mockImplementation(function () {
    return { send: mockS3Send };
  }),
  PutObjectCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'PutObject', input };
  }),
}));

import { runDataPumpExport } from './data-pump-export.js';

/** Path A by default — `recMigrationStrategy` is what selects the path. */
function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'orcl-db1',
    targetAWSRegion: 'us-east-1',
    migrationSchemas: ['APPSCHEMA'],
    recMigrationStrategy: 'oracle-data-pump',
    ...overrides,
  } as unknown as IInventoryRecord;
}

function makePathBRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return makeRecord({
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    ...overrides,
  } as Partial<IInventoryRecord>);
}

function makeSettings(
  overrides: Partial<IMigrationExecutionSettings> = {},
): IMigrationExecutionSettings {
  return {
    migrationId: MIGRATION_ID,
    executionMode: 'hybrid',
    workerPlacement: 'option-a',
    ...overrides,
  } as IMigrationExecutionSettings;
}

/**
 * The export-user readiness probe (assertExportUserReady) is the first SQL every
 * Hybrid run issues, so every Hybrid test has to answer it before the export
 * kickoff. Defaults to a user that can run the Export.
 */
function readinessResult(
  flags: Partial<
    Record<'QUOTA' | 'CREATE_TABLE' | 'DBMS_CRYPTO', 'YES' | 'NO'>
  > = {},
) {
  const resolved = {
    QUOTA: 'YES',
    CREATE_TABLE: 'YES',
    DBMS_CRYPTO: 'YES',
    ...flags,
  };
  return {
    stdout: [
      'MAT_EXPORT_USER:MAT_EXPORT:USERS',
      ...Object.entries(resolved).map(
        ([name, v]) => `MAT_EXPORT_READY:${name}:${v}`,
      ),
    ].join('\n'),
    stderr: '',
    exitCode: 0,
    errors: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useRecord(makeRecord());
  mockLoadOrCreateExternalId.mockResolvedValue('ext-id-1');
  mockAssumeExecutorRole.mockReturnValue('credentials' as never);
  mockGetOracleSourceDbSecret.mockResolvedValue({
    host: 'source.example.com',
    port: 1521,
    connectType: 'SERVICE_NAME',
    connectValue: 'ORCL',
    username: 'mat_export',
    password: 'secret',
  });
  mockS3Send.mockResolvedValue({});
  mockSaveExportScn.mockResolvedValue(undefined);
});

describe('runDataPumpExport (Path A)', () => {
  it('Hybrid mode: throws when targetAwsAccountId is not configured', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ executionMode: 'hybrid', targetAwsAccountId: undefined }),
    );

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /targetAwsAccountId/,
    );
  });

  it('Hybrid mode: runs Export, polls to completion, and uploads the manifest to S3', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // status poll
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // sha256 compute

    const output = await runDataPumpExport(MIGRATION_ID, record);

    expect(output.sha256Manifest).toBe('ABCDEF0123');
    expect(mockRunSqlInline).toHaveBeenCalledTimes(4);
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    const putCommand = mockS3Send.mock.calls[0][0];
    expect(putCommand.input).toEqual({
      Bucket: 'orcl-db1-landing-123456789012',
      Key: `orcl-db1-${MIGRATION_ID}.dmp.sha256`,
      Body: 'ABCDEF0123',
    });
  });

  it('Hybrid mode: takes no SCN and pins the Export to no FLASHBACK_SCN', async () => {
    // The one thing that separates the two paths. Path A quiesces the Source
    // before Export, so there is no CDC boundary to align: reading an SCN here
    // would be a wasted Source round-trip, and pinning FLASHBACK_SCN would
    // expose the Export to ORA-01555 on a long-running job for no benefit.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    const output = await runDataPumpExport(MIGRATION_ID, record);

    expect(output.scn).toBeNull();
    expect(mockSaveExportScn).not.toHaveBeenCalled();
    const exportSql = String(mockRunSqlInline.mock.calls[1][1]);
    expect(exportSql).not.toContain('FLASHBACK_SCN');
    expect(exportSql).not.toContain('CURRENT_SCN');
  });

  it('Hybrid mode: throws when the Export kickoff reports ORA errors', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce({
        stdout: 'ORA-31626: job does not exist',
        stderr: '',
        exitCode: 1,
        errors: [{ code: 'ORA-31626', message: 'job does not exist' }],
      });

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /ORA-31626/,
    );
  });

  it('Hybrid mode: refuses to start when the export user has no tablespace quota', async () => {
    // The measured cause of the reported ORA-31626: DBMS_DATAPUMP
    // cannot create its master table. The point of the check is that the
    // operator is told about the quota instead of about a job that "does not
    // exist", so the message must name the tablespace and the fix.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline.mockResolvedValueOnce(readinessResult({ QUOTA: 'NO' }));

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /QUOTA UNLIMITED ON USERS/,
    );
    // The Export was never issued — only the probe ran.
    expect(mockRunSqlInline).toHaveBeenCalledTimes(1);
  });

  it('Hybrid mode: refuses to start when the export user cannot execute DBMS_CRYPTO', async () => {
    // Not needed until after the Export, which is exactly why it is checked
    // before: otherwise a production-sized export runs to completion and then
    // fails on PLS-00201 computing the manifest.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline.mockResolvedValueOnce(
      readinessResult({ DBMS_CRYPTO: 'NO' }),
    );

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /DBMS_CRYPTO/,
    );
    expect(mockRunSqlInline).toHaveBeenCalledTimes(1);
  });

  it('Hybrid mode: fails, starting nothing, when the Source does not answer the export-user check', async () => {
    // The check returns in under a second, so a Source that does not answer it
    // would also hang the statements after it; without a timeout the task
    // would never return.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline.mockRejectedValueOnce(
      new Error('sqlplus timed out after 60000ms'),
    );

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /did not answer MAT's export-user check within 60s.*Nothing was started/s,
    );
    expect(mockRunSqlInline).toHaveBeenCalledTimes(1);
    expect(mockRunSqlInline.mock.calls[0][2]).toEqual({ timeout: 60_000 });
  });

  it('Hybrid mode: a probe that reports nothing does not block the Export', async () => {
    // Deliberately asymmetric with Import's pre-flight: the statement right
    // after this one is the OPEN that would fail anyway, so a probe that cannot
    // report costs a worse error message, not a blocked migration. A new gate
    // must not break Sources where the Export works today.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // probe said nothing
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    const output = await runDataPumpExport(MIGRATION_ID, record);

    expect(output.sha256Manifest).toBe('ABCDEF0123');
  });

  it('Hybrid mode: throws when the Export job never completes', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:STOPPED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      // A terminal state sends MAT to the log file before it gives up; with no
      // log there is nothing to contradict the STOPPED state.
      .mockResolvedValueOnce({
        stdout: 'MAT_LOG_OUTCOME:NO_LOG',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /did not complete/,
    );
  });

  it('Hybrid mode: treats NOT RUNNING as success when the log says the job completed', async () => {
    // DataPump destroys the job the moment it finishes, so a job that completes
    // inside one poll interval reports exactly the same NOT RUNNING as a job
    // that never started — the log file is what tells them apart.
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:NOT RUNNING',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // status poll — job already torn down
      .mockResolvedValueOnce({
        stdout: 'MAT_LOG_OUTCOME:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // log read
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // sha256 compute

    const output = await runDataPumpExport(MIGRATION_ID, record);

    expect(output.sha256Manifest).toBe('ABCDEF0123');
    expect(mockS3Send).toHaveBeenCalledTimes(1);
  });
});

describe('runDataPumpExport (stalled IDLING job)', () => {
  const idle = (workers: number) => ({
    stdout: `MAT_JOB_STATE:IDLING\nMAT_JOB_SESSIONS:${workers + 1},1`,
    stderr: '',
    exitCode: 0,
    errors: [],
  });
  const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };

  beforeEach(() => {
    vi.useFakeTimers();
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    mockRunSqlInline.mockReset();
  });

  // buildExportSql also stops a same-named job before OPEN, so leave the kickoff out.
  const isStop = (sql: string) =>
    sql.includes('STOP_JOB(h1, 1, 0)') && !sql.includes('DBMS_DATAPUMP.OPEN');
  /** Answer every call with `idle(1)` until the stop, then `afterStop`. */
  const idleUntilStopped = (afterStop: () => Promise<unknown>) => {
    let stopped = false;
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok) // export kickoff
      .mockImplementation(async (_c: string, sql: string) => {
        if (isStop(sql)) {
          stopped = true;
          return ok;
        }
        return stopped ? afterStop() : idle(1);
      });
  };

  it('stops the job, checks it is gone, and fails after 5 minutes IDLING with no worker', async () => {
    idleUntilStopped(async () => ({ ...ok, stdout: 'MAT_JOB_ABSENT' }));

    const run = runDataPumpExport(MIGRATION_ID, record);
    const assertion = expect(run).rejects.toThrow(
      /sat IDLING with no worker for 5 minutes\. MAT stopped it.*Export is safe to re-run\.$/s,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await assertion;

    const calls = mockRunSqlInline.mock.calls;
    const stops = calls.filter((c) => isStop(String(c[1])));
    expect(stops).toHaveLength(1);
    // Bounded like the status query: the stalled database can block ATTACH too.
    expect(stops[0][2]).toEqual({ timeout: 60_000 });
    // 30 polls, then the stop is confirmed from the job list, not by ATTACH.
    expect(
      calls.filter((c) => String(c[1]).includes('MAT_JOB_STATE')),
    ).toHaveLength(30);
    const presence = calls.filter((c) =>
      String(c[1]).includes('user_datapump_jobs WHERE job_name'),
    );
    expect(presence.length).toBeGreaterThanOrEqual(1);
    expect(presence.at(-1)?.[2]).toEqual({ timeout: 60_000 });
  });

  it.each([
    [
      'is still listed',
      async () => ({ ...ok, stdout: 'MAT_JOB_PRESENT:IDLING' }),
      /it still reports IDLING/,
    ],
    [
      // ATTACH failing makes buildStatusCheckSql print NOT RUNNING; the job
      // list is what says whether the job went.
      'is still listed though ATTACH fails',
      async () => ({
        ...ok,
        stdout: 'MAT_JOB_STATE:NOT RUNNING\nMAT_JOB_PRESENT:STOP PENDING',
      }),
      /it still reports STOP PENDING/,
    ],
    [
      'cannot be looked up',
      async () => ({
        ...ok,
        stdout: 'MAT_JOB_CHECK_ERROR:ORA-01031: insufficient privileges',
      }),
      /could not read the job list in time/,
    ],
    [
      'does not answer',
      async () => {
        throw new Error('sqlplus timed out after 60000ms');
      },
      /could not read the job list in time/,
    ],
  ])(
    'does not claim the job was stopped when it %s afterwards',
    async (_label, afterStop, seen) => {
      idleUntilStopped(afterStop);

      const run = runDataPumpExport(MIGRATION_ID, record);
      const assertion = run.catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const err = (await assertion) as Error;

      expect(err.message).toMatch(seen);
      expect(err.message).toMatch(/could not confirm that it stopped/);
      expect(err.message).not.toMatch(/MAT stopped it/);
      expect(err.message).toMatch(/safe to re-run once the job is gone/);
    },
  );

  it('keeps polling an IDLING job whose worker is still there', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok);
    for (let i = 0; i < 40; i++)
      mockRunSqlInline.mockResolvedValueOnce(idle(2));
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    const run = runDataPumpExport(MIGRATION_ID, record);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const output = await run;

    expect(output.sha256Manifest).toBe('ABCDEF0123');
    const calls = mockRunSqlInline.mock.calls.map((c) => String(c[1]));
    expect(
      calls.some(
        (sql) =>
          sql.includes('STOP_JOB(h1, 1, 0)') &&
          !sql.includes('DBMS_DATAPUMP.OPEN'),
      ),
    ).toBe(false);
  });
});

describe('runDataPumpExport (status query timeout)', () => {
  const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
  const timedOut = new Error('sqlplus timed out after 60000ms');

  beforeEach(() => {
    vi.useFakeTimers();
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    mockRunSqlInline.mockReset();
  });

  it('gives up after 5 status queries in a row do not answer', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok) // export kickoff
      .mockRejectedValue(timedOut);

    const run = runDataPumpExport(MIGRATION_ID, record);
    const assertion = expect(run).rejects.toThrow(
      /did not answer within 60s, 5 times.*could not read the job list in time.*safe to re-run once the job is gone\.$/s,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await assertion;
    expect(mockRunSqlInline.mock.calls[2][2]).toEqual({ timeout: 60_000 });
  });

  // The job may still be filling DATA_PUMP_DIR, and the throw frees the
  // Source host's slot for the next Export there.
  it('stops the job before giving up, and says so when it is gone', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok) // export kickoff
      .mockImplementation(async (_c: string, sql: string) => {
        if (sql.includes('STOP_JOB(h1, 1, 0)')) return ok;
        if (sql.includes('MAT_JOB_ABSENT')) {
          return { ...ok, stdout: 'MAT_JOB_ABSENT' };
        }
        throw timedOut;
      });

    const run = runDataPumpExport(MIGRATION_ID, record);
    const assertion = expect(run).rejects.toThrow(
      /did not answer within 60s, 5 times.*MAT stopped it.*Export is safe to re-run\.$/s,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await assertion;
    const stops = mockRunSqlInline.mock.calls.filter((c) =>
      String(c[1]).includes('STOP_JOB(h1, 1, 0)'),
    );
    expect(stops).toHaveLength(2); // the kickoff's own drop, then the stop
    expect(stops[1][2]).toEqual({ timeout: 60_000 });
  });

  it('stops a job still running when the polling window runs out', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok) // export kickoff
      .mockImplementation(async (_c: string, sql: string) => {
        if (sql.includes('STOP_JOB(h1, 1, 0)')) return ok;
        if (sql.includes('MAT_JOB_ABSENT')) {
          return { ...ok, stdout: 'MAT_JOB_ABSENT' };
        }
        return {
          ...ok,
          stdout: 'MAT_JOB_STATE:EXECUTING\nMAT_JOB_SESSIONS:3,1',
        };
      });

    const run = runDataPumpExport(MIGRATION_ID, record);
    const assertion = expect(run).rejects.toThrow(
      /polling window\. It had not failed.*MAT tried to stop it.*MAT stopped it.*Export is safe to re-run\.$/s,
    );
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    await assertion;
    expect(
      mockRunSqlInline.mock.calls.filter((c) =>
        String(c[1]).includes('STOP_JOB(h1, 1, 0)'),
      ),
    ).toHaveLength(2);
  });

  // A resumable quota wait in the master-table build holds the start call
  // itself, inside the Source host's slot. Bounded, and the job OPEN left
  // behind is stopped before the slot is freed.
  it('stops the job and fails when the Export start call does not return in time', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockRejectedValueOnce(timedOut) // export kickoff
      .mockImplementation(async (_c: string, sql: string) => {
        if (sql.includes('STOP_JOB(h1, 1, 0)')) return ok;
        if (sql.includes('MAT_JOB_ABSENT')) {
          return { ...ok, stdout: 'MAT_JOB_ABSENT' };
        }
        throw new Error(`unexpected SQL: ${sql}`);
      });
    const withSourceHost = vi.fn(async <T>(work: () => Promise<T>) => work());

    await expect(
      runDataPumpExport(MIGRATION_ID, record, { withSourceHost }),
    ).rejects.toThrow(
      /did not start within 5 minutes\. MAT stopped it.*dba_resumable.*Export is safe to re-run\.$/s,
    );
    const calls = mockRunSqlInline.mock.calls;
    expect(calls[1][2]).toEqual({ timeout: 5 * 60_000 });
    expect(String(calls[2][1])).toContain('STOP_JOB(h1, 1, 0)');
    expect(calls[2][2]).toEqual({ timeout: 60_000 });
    // No polling and no hash after a start that did not return.
    expect(calls.some((c) => String(c[1]).includes('MAT_SHA256'))).toBe(false);
    expect(withSourceHost).toHaveBeenCalledTimes(1);
  });

  it('says so when the job a timed-out start left behind cannot be confirmed stopped', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockRejectedValue(timedOut);

    const run = runDataPumpExport(MIGRATION_ID, record);
    const assertion = expect(run).rejects.toThrow(
      /did not start within 5 minutes\. MAT tried to stop it, but could not confirm.*safe to re-run once the job is gone\.$/s,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
  });

  it('fails with a bounded wait when the log of a job no longer running cannot be read', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok) // export kickoff
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:NOT RUNNING' })
      .mockRejectedValueOnce(timedOut); // log read

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /no longer running \(state: NOT RUNNING\).*could not read .*\.log.*within 60s.*safe to re-run\.$/s,
    );
    expect(mockRunSqlInline.mock.calls[3][2]).toEqual({ timeout: 60_000 });
    expect(mockRunSqlInline).toHaveBeenCalledTimes(4);
  });

  it('keeps polling after a single lost poll', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(timedOut)
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:COMPLETED' })
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_SHA256:ABCDEF0123' });

    const run = runDataPumpExport(MIGRATION_ID, record);
    await vi.advanceTimersByTimeAsync(60_000);
    const output = await run;
    expect(output.sha256Manifest).toBe('ABCDEF0123');
  });
});

describe('runDataPumpExport (Path B)', () => {
  // Path B runs the same Export as Path A, pinned to a FLASHBACK_SCN so that
  // ab3StartDmsCdc can start CDC from exactly the snapshot the dump was taken
  // at (§6.4.1 B1/C2). These cases came from the separate runDataPumpExportScn
  // runner that this now covers.
  beforeEach(() => {
    useRecord(makePathBRecord());
  });

  it('Hybrid mode: throws when targetAwsAccountId is not configured', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ executionMode: 'hybrid', targetAwsAccountId: undefined }),
    );

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /targetAwsAccountId/,
    );
  });

  it("Hybrid mode: reads the SCN only once it holds the Source host's slot, and leaves it for the S3 upload", async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: 'MAT_SCN:123456789',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // current SCN query
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // status poll
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // sha256 compute
    const sqlInsideSlot: string[] = [];
    const withSourceHost = vi.fn(async <T>(work: () => Promise<T>) => {
      // Only the export-user pre-flight has run before the slot is taken.
      expect(mockRunSqlInline).toHaveBeenCalledTimes(1);
      const result = await work();
      sqlInsideSlot.push(
        ...mockRunSqlInline.mock.calls.slice(1).map((c) => c[1] as string),
      );
      expect(mockS3Send).not.toHaveBeenCalled();
      return result;
    });

    const output = await runDataPumpExport(MIGRATION_ID, record, {
      withSourceHost,
    });

    expect(withSourceHost).toHaveBeenCalledTimes(1);
    expect(sqlInsideSlot).toHaveLength(4);
    expect(sqlInsideSlot[0]).toMatch(/current_scn/i);
    expect(output.scn).toBe('123456789');
    expect(output.sha256Manifest).toBe('ABCDEF0123');
    expect(mockS3Send).toHaveBeenCalledTimes(1);
  });

  it('Hybrid mode: reads the current SCN, runs Export with FLASHBACK_SCN, polls, uploads the manifest, and persists the SCN', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: 'MAT_SCN:123456789',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // current SCN query
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // export kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // status poll
      .mockResolvedValueOnce({
        stdout: 'MAT_SHA256:ABCDEF0123',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // sha256 compute

    const output = await runDataPumpExport(MIGRATION_ID, record);

    expect(output.scn).toBe('123456789');
    expect(output.sha256Manifest).toBe('ABCDEF0123');
    expect(mockSaveExportScn).toHaveBeenCalledWith(
      MIGRATION_ID,
      'orcl-db1',
      '123456789',
    );
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    // The SCN must reach the Export itself, not just the output: an Export that
    // reports an SCN it was not pinned to hands DMS a boundary the dump does
    // not actually match.
    expect(String(mockRunSqlInline.mock.calls[2][1])).toContain(
      "name => 'FLASHBACK_SCN', value => 123456789",
    );
  });

  it('Hybrid mode: throws when the current SCN cannot be read', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: 'no marker',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /CURRENT_SCN/,
    );
    // Bailing out before the Export is the point: an Export with no
    // FLASHBACK_SCN would succeed and leave CDC with no boundary to resume at.
    // Only the pre-flight and the SCN read ran.
    expect(mockRunSqlInline).toHaveBeenCalledTimes(2);
  });

  it('Hybrid mode: fails before Export when the CURRENT_SCN query does not answer in time', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult())
      .mockRejectedValueOnce(new Error('sqlplus timed out after 60000ms'));

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /did not answer MAT's CURRENT_SCN query within 60s.*Nothing was started/s,
    );
    expect(mockRunSqlInline.mock.calls[1][2]).toEqual({ timeout: 60_000 });
    expect(mockRunSqlInline).toHaveBeenCalledTimes(2);
  });

  it('Hybrid mode: throws when the Export kickoff reports ORA errors', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({
        executionMode: 'hybrid',
        targetAwsAccountId: '123456789012',
      }),
    );
    mockRunSqlInline
      .mockResolvedValueOnce(readinessResult()) // export-user pre-flight
      .mockResolvedValueOnce({
        stdout: 'MAT_SCN:123456789',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'ORA-31626: job does not exist',
        stderr: '',
        exitCode: 0,
        errors: [{ code: 'ORA-31626', message: 'job does not exist' }],
      });

    await expect(runDataPumpExport(MIGRATION_ID, record)).rejects.toThrow(
      /FLASHBACK_SCN\) failed to start: ORA-31626/,
    );
    expect(mockSaveExportScn).not.toHaveBeenCalled();
  });
});
