/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IMigrationExecutionSettings } from '../schema/execution-settings.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

let record: IInventoryRecord;
function useRecord(value: IInventoryRecord): void {
  record = value;
}

const { mockLoadExecutionSettings } = vi.hoisted(() => ({
  mockLoadExecutionSettings: vi.fn(),
}));
vi.mock('../procedures/inventory-io.js', () => ({
  loadExecutionSettings: mockLoadExecutionSettings,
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

const {
  mockResolveDmsTaskContext,
  mockGetDmsTaskIdentifiers,
  mockStopDmsCdc,
  mockEnsureDmsCdcRunning,
  mockDescribeCdcTaskForGate,
} = vi.hoisted(() => ({
  mockResolveDmsTaskContext: vi.fn(),
  mockGetDmsTaskIdentifiers: vi.fn(),
  mockStopDmsCdc: vi.fn(),
  mockEnsureDmsCdcRunning: vi.fn(),
  mockDescribeCdcTaskForGate: vi.fn(),
}));
vi.mock('./dms-cdc.js', () => ({
  resolveDmsTaskContext: mockResolveDmsTaskContext,
  getDmsTaskIdentifiers: mockGetDmsTaskIdentifiers,
  stopDmsCdc: mockStopDmsCdc,
  ensureDmsCdcRunning: mockEnsureDmsCdcRunning,
  describeCdcTaskForGate: mockDescribeCdcTaskForGate,
}));

const { mockGetDmsCdcMetrics } = vi.hoisted(() => ({
  mockGetDmsCdcMetrics: vi.fn(),
}));
vi.mock('./dms-cloudwatch-metrics.js', () => ({
  getDmsCdcMetrics: mockGetDmsCdcMetrics,
}));

const { mockLoadFrozenScn, mockSaveFrozenScn } = vi.hoisted(() => ({
  mockLoadFrozenScn: vi.fn(),
  mockSaveFrozenScn: vi.fn(),
}));
vi.mock('./frozen-scn-store.js', () => ({
  loadFrozenScn: mockLoadFrozenScn,
  saveFrozenScn: mockSaveFrozenScn,
}));

const { mockGetTargetDbSecret, mockReadCfnStackOutputs } = vi.hoisted(() => ({
  mockGetTargetDbSecret: vi.fn(),
  mockReadCfnStackOutputs: vi.fn(),
}));
vi.mock('./target-db-secret.js', () => ({
  getTargetDbSecret: mockGetTargetDbSecret,
}));
vi.mock('./cfn-outputs.js', () => ({
  readCfnStackOutputs: mockReadCfnStackOutputs,
}));

vi.mock('@aws-sdk/client-database-migration-service', () => ({
  DatabaseMigrationServiceClient: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

import { runFinalCdcWait } from './final-cdc-wait.js';

function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'orcl-db1',
    targetAWSRegion: 'us-east-1',
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    ...overrides,
  } as unknown as IInventoryRecord;
}

function makeSettings(
  overrides: Partial<IMigrationExecutionSettings> = {},
): IMigrationExecutionSettings {
  return {
    migrationId: MIGRATION_ID,
    executionMode: 'dba',
    workerPlacement: 'option-a',
    targetAwsAccountId: '123456789012',
    ...overrides,
  } as IMigrationExecutionSettings;
}

/** A real checkpoint (14-af1-frozen-scn-gate) carrying `scn`. */
function checkpointAt(scn: bigint): string {
  const hex = (n: bigint) => n.toString(16).padStart(8, '0');
  return `checkpoint:V1#1#${hex(scn >> 32n)}.${hex(scn & 0xffffffffn)}.00000001.0000.00.0000:131.1.16#0#0#*#0#1`;
}
const ok = (stdout: string) => ({
  stdout,
  stderr: '',
  exitCode: 0,
  errors: [],
});

/** What the Target's recovery table answers, poll by poll (the last repeats). */
let appliedAnswers: string[] = [];
function answerApplied(...answers: string[]): void {
  appliedAnswers = answers;
}
const appliedScn = (scn: bigint) => `MAT_TXN_CHECKPOINT:${checkpointAt(scn)}`;

beforeEach(() => {
  vi.clearAllMocks();
  appliedAnswers = [];
  mockRunSqlInline.mockImplementation(async (_c: string, sql: string) => {
    if (sql.includes('awsdms_txn_state')) {
      const answer =
        appliedAnswers.length > 1 ? appliedAnswers.shift()! : appliedAnswers[0];
      return ok(answer ?? 'MAT_TXN_NO_ROW');
    }
    return ok('MAT_SCN:555000111');
  });
  mockGetTargetDbSecret.mockResolvedValue({
    username: 'admin',
    password: 'pw',
  });
  mockReadCfnStackOutputs.mockResolvedValue({
    EndpointAddress: 'target.example.com',
    EndpointPort: '1521',
  });
  mockGetDmsCdcMetrics.mockResolvedValue({
    cdcLagSeconds: 1,
    pendingChangesCount: 0,
  });
  useRecord(makeRecord());
  mockLoadExecutionSettings.mockResolvedValue(makeSettings());
  mockLoadFrozenScn.mockResolvedValue('123456789');
  mockResolveDmsTaskContext.mockResolvedValue({
    region: 'us-east-1',
    credentials: 'credentials',
    taskArn: 'arn:aws:dms:us-east-1:123456789012:task:ABC123',
  });
  mockGetDmsTaskIdentifiers.mockResolvedValue({
    replicationTaskIdentifier: 'my-task',
    replicationInstanceIdentifier: 'my-instance',
  });
  mockStopDmsCdc.mockResolvedValue({ taskArn: 'arn', stoppedAt: 'x' });
  mockEnsureDmsCdcRunning.mockResolvedValue({ resumed: false });
  mockDescribeCdcTaskForGate.mockResolvedValue(undefined);
});

describe('runFinalCdcWait', () => {
  it.each(['1,234,567', '0x1A2B', ' 123'])(
    'Path B: refuses a frozen SCN of %j before touching the replication task',
    async (value) => {
      mockLoadFrozenScn.mockResolvedValue(value);

      await expect(runFinalCdcWait(MIGRATION_ID, record)).rejects.toThrow(
        /is not an SCN: it must be digits only\. Go back to UQ7Q/,
      );
      expect(mockEnsureDmsCdcRunning).not.toHaveBeenCalled();
    },
  );

  it('Path B: resumes a task an earlier AF1 left stopped, then gates and stops it', async () => {
    mockEnsureDmsCdcRunning.mockResolvedValue({ resumed: true });
    answerApplied(appliedScn(123456790n));

    const output = await runFinalCdcWait(MIGRATION_ID, record);

    expect(output.resumedCdc).toBe(true);
    expect(output.gateBasis).toBe('applied-scn');
    expect(mockEnsureDmsCdcRunning).toHaveBeenCalledWith(
      expect.anything(),
      'arn:aws:dms:us-east-1:123456789012:task:ABC123',
    );
    // Resumed before the first look at the applied position.
    expect(mockEnsureDmsCdcRunning.mock.invocationCallOrder[0]).toBeLessThan(
      mockRunSqlInline.mock.invocationCallOrder[0],
    );
    expect(mockStopDmsCdc).toHaveBeenCalledTimes(1);
  });

  it('Path B: fails without waiting when the task cannot be made to run', async () => {
    mockEnsureDmsCdcRunning.mockRejectedValue(
      new Error("DMS replication task arn is 'failed'"),
    );

    await expect(runFinalCdcWait(MIGRATION_ID, record)).rejects.toThrow(
      /is 'failed'/,
    );
    expect(mockGetDmsCdcMetrics).not.toHaveBeenCalled();
    expect(mockStopDmsCdc).not.toHaveBeenCalled();
  });

  it('Path B, Hybrid mode: reads and freezes the Source CURRENT_SCN itself when none is recorded yet', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ executionMode: 'hybrid' }),
    );
    mockLoadFrozenScn.mockResolvedValue(null);
    mockGetOracleSourceDbSecret.mockResolvedValue({
      host: 'source.example.com',
      port: 1521,
      connectType: 'SERVICE_NAME',
      connectValue: 'ORCL',
      username: 'mat_export',
      password: 'secret',
    });
    answerApplied(appliedScn(555000200n));

    const output = await runFinalCdcWait(MIGRATION_ID, record);

    expect(output.frozenScn).toBe('555000111');
    expect(mockSaveFrozenScn).toHaveBeenCalledWith(
      MIGRATION_ID,
      'orcl-db1',
      '555000111',
    );
  });

  it('Path B, Hybrid mode: throws when the Source CURRENT_SCN cannot be read', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ executionMode: 'hybrid' }),
    );
    mockLoadFrozenScn.mockResolvedValue(null);
    mockGetOracleSourceDbSecret.mockResolvedValue({
      host: 'source.example.com',
      port: 1521,
      connectType: 'SERVICE_NAME',
      connectValue: 'ORCL',
      username: 'mat_export',
      password: 'secret',
    });
    mockRunSqlInline.mockResolvedValue(ok('no marker'));

    await expect(runFinalCdcWait(MIGRATION_ID, record)).rejects.toThrow(
      /Could not read the Source's frozen CURRENT_SCN/,
    );
  });

  it('Path B: clears the gate once DMS has applied up to the frozen SCN, and stops CDC', async () => {
    answerApplied(appliedScn(123456790n));

    const output = await runFinalCdcWait(MIGRATION_ID, record);

    expect(output.frozenScn).toBe('123456789');
    expect(output.gateBasis).toBe('applied-scn');
    expect(output.appliedScn).toBe('123456790');
    expect(output.warnings).toBeUndefined();
    expect(output.resumedCdc).toBeUndefined();
    expect(output.gateClearedAt).not.toBeNull();
    expect(output.stoppedAt).not.toBeNull();
    expect(mockStopDmsCdc).toHaveBeenCalledTimes(1);
    // The recovery table is in the schema the Target endpoint connects as.
    const tableQuery = mockRunSqlInline.mock.calls.find(([, sql]) =>
      String(sql).includes('awsdms_txn_state'),
    );
    expect(String(tableQuery?.[1])).toContain('"ADMIN"."awsdms_txn_state"');
    expect(String(tableQuery?.[1])).toContain("USING 'my-task'");
    expect(tableQuery?.[2]).toEqual({ timeout: 60_000 });
  });

  it('Path B: keeps waiting while the applied SCN is short of the frozen SCN, then clears', async () => {
    vi.useFakeTimers();
    try {
      // Measured after quiesce: stuck at the last application commit, just
      // below the frozen SCN, until the status table's next write moves it past.
      answerApplied(
        appliedScn(123456786n),
        appliedScn(123456786n),
        appliedScn(123456900n),
      );

      const run = runFinalCdcWait(MIGRATION_ID, record);
      await vi.advanceTimersByTimeAsync(60_000);
      const output = await run;

      expect(output.appliedScn).toBe('123456900');
      expect(mockStopDmsCdc).toHaveBeenCalledTimes(1);
      expect(
        mockRunSqlInline.mock.calls.filter(([, sql]) =>
          String(sql).includes('awsdms_txn_state'),
        ),
      ).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Path B: does not clear on CloudWatch alone while the applied SCN is short (the measured false pass)', async () => {
    vi.useFakeTimers();
    try {
      // lag 1 s, pending 0 (the beforeEach metrics): the old gate passed here.
      answerApplied(appliedScn(123456786n));

      const run = runFinalCdcWait(MIGRATION_ID, record).catch((e: Error) => e);
      await vi.runAllTimersAsync();
      const err = (await run) as Error;

      expect(err.message).toMatch(/frozen SCN is 123456789/);
      expect(err.message).toMatch(/applied the Source up to SCN 123456786/);
      expect(err.message).toMatch(/MAT does not write to the Source itself/);
      // Points at the setting that moves the position on a quiet Source, not at
      // a commit outside the migration, which DMS skips.
      expect(err.message).toMatch(/ControlTablesSettings\.StatusTableEnabled/);
      expect(err.message).not.toMatch(/commit one row/);
      expect(mockStopDmsCdc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Path B: names what DMS reports about the task, before the advice about Source commits, when the gate never clears', async () => {
    vi.useFakeTimers();
    try {
      // A resume can fail with the same text as an earlier, recovered failure,
      // which ensureDmsCdcRunning cannot tell apart; the task stays 'running'.
      answerApplied(appliedScn(123456786n));
      mockDescribeCdcTaskForGate.mockResolvedValue(
        "DMS reports the replication task as 'running', with this failure recorded (it may be from before this run): Failed to add the REDO sequence '41' [1022318].",
      );

      const run = runFinalCdcWait(MIGRATION_ID, record).catch((e: Error) => e);
      await vi.runAllTimersAsync();
      const err = (await run) as Error;

      expect(err.message).toMatch(
        /frozen SCN is 123456789.*REDO sequence '41' \[1022318\]\. Otherwise: DMS only moves this position/s,
      );
      expect(mockDescribeCdcTaskForGate).toHaveBeenCalledWith(
        expect.anything(),
        'arn:aws:dms:us-east-1:123456789012:task:ABC123',
      );
      expect(mockStopDmsCdc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Path B: keeps the gate failure as it is when the task cannot be described', async () => {
    vi.useFakeTimers();
    try {
      answerApplied(appliedScn(123456786n));
      mockDescribeCdcTaskForGate.mockRejectedValue(
        new Error('ThrottlingException'),
      );

      const run = runFinalCdcWait(MIGRATION_ID, record).catch((e: Error) => e);
      await vi.runAllTimersAsync();
      const err = (await run) as Error;

      expect(err.message).toMatch(/applied the Source up to SCN 123456786/);
      expect(err.message).not.toMatch(/ThrottlingException|Otherwise:/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Path B: keeps waiting through an unreadable Target and names the reason if it never clears', async () => {
    vi.useFakeTimers();
    try {
      mockGetTargetDbSecret.mockRejectedValue(new Error('secret not found'));

      const run = runFinalCdcWait(MIGRATION_ID, record).catch((e: Error) => e);
      await vi.runAllTimersAsync();
      const err = (await run) as Error;

      expect(err.message).toMatch(
        /could not read how far DMS has applied \(secret not found\)/,
      );
      expect(mockStopDmsCdc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a task deployed without the recovery table', () => {
    beforeEach(() => answerApplied('MAT_TXN_NO_TABLE'));

    it('falls back to pending=0 and lag near zero, and warns', async () => {
      const output = await runFinalCdcWait(MIGRATION_ID, record);

      expect(output.gateBasis).toBe('metrics');
      expect(output.appliedScn).toBeNull();
      expect(output.pendingChangesCount).toBe(0);
      expect(output.cdcLagSeconds).toBe(1);
      expect(output.warnings).toEqual([
        expect.stringMatching(/no recovery table.*TaskRecoveryTableEnabled/s),
      ]);
      expect(mockStopDmsCdc).toHaveBeenCalledTimes(1);
      // Asked once; the table does not appear mid-task.
      expect(
        mockRunSqlInline.mock.calls.filter(([, sql]) =>
          String(sql).includes('awsdms_txn_state'),
        ),
      ).toHaveLength(1);
    });

    it('does not stop CDC while pending changes remain', async () => {
      vi.useFakeTimers();
      try {
        mockGetDmsCdcMetrics.mockResolvedValue({
          cdcLagSeconds: 1,
          pendingChangesCount: 42,
        });

        const run = runFinalCdcWait(MIGRATION_ID, record).catch(
          (error: unknown) => error,
        );
        await vi.runAllTimersAsync();

        const result = await run;
        expect(result).toBeInstanceOf(Error);
        expect((result as Error).message).toMatch(/did not clear.*pending=42/);
        expect(mockStopDmsCdc).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
