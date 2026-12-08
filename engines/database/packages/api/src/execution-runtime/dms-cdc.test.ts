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

const { mockReadCfnStackOutputs } = vi.hoisted(() => ({
  mockReadCfnStackOutputs: vi.fn(),
}));
vi.mock('./cfn-outputs.js', () => ({
  readCfnStackOutputs: mockReadCfnStackOutputs,
}));

const { mockLoadExportScn } = vi.hoisted(() => ({
  mockLoadExportScn: vi.fn(),
}));
vi.mock('./scn-store.js', () => ({
  loadExportScn: mockLoadExportScn,
}));

const { mockGetOracleSourceDbSecret } = vi.hoisted(() => ({
  mockGetOracleSourceDbSecret: vi.fn(),
}));
vi.mock('./source-db-secret.js', () => ({
  getOracleSourceDbSecret: mockGetOracleSourceDbSecret,
}));

// The Target connection the identity columns are opened through.
vi.mock('./target-db-secret.js', () => ({
  getTargetDbSecret: vi.fn().mockResolvedValue({
    username: 'admin',
    password: 'secret',
  }),
}));
vi.mock('./target-connection.js', () => ({
  buildTargetConnectString: () => 'admin/secret@target:1521/ORCL',
}));
vi.mock('./target-auth-failure.js', () => ({
  assertTargetCredentialsUsable: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./resolve-record.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resolve-record.js')>()),
  resolveMigrationSchemas: () => ['SCHEMA1'],
}));

const {
  mockLoadIdentityColumns,
  mockSaveIdentityColumns,
  mockReadIdentityColumnStates,
  mockOpenIdentityColumns,
} = vi.hoisted(() => ({
  mockLoadIdentityColumns: vi.fn(),
  mockSaveIdentityColumns: vi.fn(),
  mockReadIdentityColumnStates: vi.fn(),
  mockOpenIdentityColumns: vi.fn(),
}));
vi.mock('./identity-column-store.js', () => ({
  loadIdentityColumns: mockLoadIdentityColumns,
  saveIdentityColumns: mockSaveIdentityColumns,
}));
vi.mock('./identity-columns.js', () => ({
  readIdentityColumnStates: mockReadIdentityColumnStates,
  openIdentityColumns: mockOpenIdentityColumns,
  toIdentityColumn: (s: Record<string, unknown>) => ({
    owner: s.owner,
    tableName: s.tableName,
    columnName: s.columnName,
    generationType: s.generationType,
    defaultOnNull: s.defaultOnNull,
  }),
}));

const { mockDmsSend } = vi.hoisted(() => ({ mockDmsSend: vi.fn() }));
vi.mock('@aws-sdk/client-database-migration-service', () => ({
  DatabaseMigrationServiceClient: vi.fn().mockImplementation(function () {
    return { send: mockDmsSend };
  }),
  DescribeConnectionsCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeConnections', input };
  }),
  DescribeEndpointsCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeEndpoints', input };
  }),
  ModifyEndpointCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'ModifyEndpoint', input };
  }),
  DescribeReplicationInstancesCommand: vi
    .fn()
    .mockImplementation(function (input) {
      return {
        __type: 'DescribeReplicationInstances',
        input,
      };
    }),
  DescribeReplicationTasksCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeReplicationTasks', input };
  }),
  StartReplicationTaskCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'StartReplicationTask', input };
  }),
  StopReplicationTaskCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'StopReplicationTask', input };
  }),
}));

import {
  describeCdcTaskForGate,
  ensureDmsCdcRunning,
  readLiveDmsTask,
  runStartDmsCdc,
  stopDmsCdc,
  getDmsTaskIdentifiers,
} from './dms-cdc.js';
import { DatabaseMigrationServiceClient } from '@aws-sdk/client-database-migration-service';

function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'orcl-db1',
    targetAWSRegion: 'us-east-1',
    ...overrides,
  } as unknown as IInventoryRecord;
}

function makeSettings(
  overrides: Partial<IMigrationExecutionSettings> = {},
): IMigrationExecutionSettings {
  return {
    migrationId: MIGRATION_ID,
    executionMode: 'hybrid',
    workerPlacement: 'option-a',
    targetAwsAccountId: '123456789012',
    ...overrides,
  } as IMigrationExecutionSettings;
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations, so one describe's
  // mockDmsSend.mockImplementation would answer the next one's calls.
  mockDmsSend.mockReset();
  useRecord(makeRecord());
  mockLoadExecutionSettings.mockResolvedValue(makeSettings());
  mockLoadOrCreateExternalId.mockResolvedValue('ext-id-1');
  mockAssumeExecutorRole.mockReturnValue('credentials' as never);
  mockLoadExportScn.mockResolvedValue('123456789');
  mockReadCfnStackOutputs.mockResolvedValue({
    ReplicationTaskArn: 'arn:aws:dms:us-east-1:123456789012:task:ABC123',
  });
  // A2 recorded no identity columns: nothing to open.
  mockLoadIdentityColumns.mockResolvedValue([]);
  mockOpenIdentityColumns.mockResolvedValue(undefined);
});

/**
 * Runs a start that reaches `running` to completion under fake timers.
 *
 * runStartDmsCdc's post-start confirmation window (three 10s polls that catch
 * a task falling back out of `running`, I-34) would otherwise make every
 * successful-start test take 30 real seconds. Rejections are returned rather
 * than thrown so the caller can assert on them after the timers have drained —
 * awaiting a rejecting promise before `runAllTimersAsync` deadlocks, since the
 * sleep it is parked on only advances under the fake clock.
 */
async function runStartWithFakeTimers(): Promise<
  Awaited<ReturnType<typeof runStartDmsCdc>> | Error
> {
  vi.useFakeTimers();
  try {
    const promise = runStartDmsCdc(MIGRATION_ID, record).catch(
      (error: unknown) => error as Error,
    );
    await vi.runAllTimersAsync();
    return await promise;
  } finally {
    vi.useRealTimers();
  }
}

describe('runStartDmsCdc', () => {
  it('throws when targetAwsAccountId is not configured', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ targetAwsAccountId: undefined }),
    );

    await expect(runStartDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /targetAwsAccountId/,
    );
  });

  it('throws when no SCN has been recorded', async () => {
    mockLoadExportScn.mockResolvedValue(null);

    await expect(runStartDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /No SCN recorded/,
    );
  });

  it('throws when ReplicationTaskArn is missing from the migration-sync stack outputs', async () => {
    mockReadCfnStackOutputs.mockResolvedValue({});

    await expect(runStartDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /ReplicationTaskArn/,
    );
  });

  it('is a no-op when the task is already running, and reports the position DMS is actually on', async () => {
    mockDmsSend.mockResolvedValueOnce({
      ReplicationTasks: [{ Status: 'running', CdcStartPosition: '731445' }],
    });

    const output = await runStartDmsCdc(MIGRATION_ID, record);

    expect(output.status).toBe('running');
    expect(output.startType).toBe('already-running');
    // The requested SCN did NOT take effect — the task was started at 731445
    // long before this Export recorded 123456789 (I-34).
    expect(output.requestedScn).toBe('123456789');
    expect(output.effectiveStartPosition).toBe('731445');
    expect(output.scnApplied).toBe(false);
    expect(output.taskArn).toBe(
      'arn:aws:dms:us-east-1:123456789012:task:ABC123',
    );
    expect(mockDmsSend).toHaveBeenCalledTimes(1); // describe only, no start
  });

  describe('reporting the CloudWatch dimension values', () => {
    const INSTANCE_ARN = 'arn:aws:dms:us-east-1:123456789012:rep:INST123';
    // The task as DMS describes it: named by CloudFormation, while AWS/DMS
    // publishes under the ARN's last segment.
    const describedTask = (status: string) => ({
      Status: status,
      ReplicationTaskIdentifier: 'rt-replicationtask-uzoxqjrmlh9xwd22',
      ReplicationInstanceArn: INSTANCE_ARN,
      CdcStartPosition: '123456789',
    });
    const answer =
      (taskStatus: () => string, instances: () => Promise<unknown>) =>
      (command: { __type: string }) => {
        switch (command.__type) {
          case 'DescribeReplicationTasks':
            return Promise.resolve({
              ReplicationTasks: [describedTask(taskStatus())],
            });
          case 'DescribeReplicationInstances':
            return instances();
          default:
            return Promise.resolve({});
        }
      };
    const instanceFound = () =>
      Promise.resolve({
        ReplicationInstances: [
          { ReplicationInstanceIdentifier: 'orcl-db1-replication-instance' },
        ],
      });

    it('reports them when the task was already running', async () => {
      mockDmsSend.mockImplementation(answer(() => 'running', instanceFound));

      const output = await runStartDmsCdc(MIGRATION_ID, record);

      expect(output.startType).toBe('already-running');
      expect(output.cloudWatchDimensions).toEqual({
        ReplicationInstanceIdentifier: 'orcl-db1-replication-instance',
        // The last segment of the stack's ReplicationTaskArn, not the name.
        ReplicationTaskIdentifier: 'ABC123',
      });
      const instanceLookup = mockDmsSend.mock.calls.find(
        (c) => c[0].__type === 'DescribeReplicationInstances',
      );
      expect(instanceLookup?.[0].input).toEqual({
        Filters: [{ Name: 'replication-instance-arn', Values: [INSTANCE_ARN] }],
      });
    });

    it('reports them when this task started the replication', async () => {
      let started = false;
      mockDmsSend.mockImplementation((command: { __type: string }) => {
        if (command.__type === 'StartReplicationTask') started = true;
        return answer(
          () => (started ? 'running' : 'ready'),
          instanceFound,
        )(command);
      });

      const output = await runStartWithFakeTimers();

      expect(output).not.toBeInstanceOf(Error);
      const result = output as Exclude<typeof output, Error>;
      expect(result.startType).toBe('start-replication');
      expect(result.cloudWatchDimensions).toEqual({
        ReplicationInstanceIdentifier: 'orcl-db1-replication-instance',
        ReplicationTaskIdentifier: 'ABC123',
      });
    });

    it('still succeeds, without them, when the instance cannot be looked up', async () => {
      mockDmsSend.mockImplementation(
        answer(
          () => 'running',
          () => Promise.reject(new Error('AccessDeniedException')),
        ),
      );

      const output = await runStartDmsCdc(MIGRATION_ID, record);

      expect(output.status).toBe('running');
      expect(output).not.toHaveProperty('cloudWatchDimensions');
    });
  });

  it('starts the task (start-replication) when the ARN resolves to no record', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [] }) // initial describe: no task record yet
      .mockResolvedValueOnce({}) // StartReplicationTask
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] }) // poll
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '123456789' },
        ],
      }); // post-start confirmation polls + read-back

    const output = await runStartWithFakeTimers();

    expect(output).not.toBeInstanceOf(Error);
    const result = output as Exclude<typeof output, Error>;
    expect(result.status).toBe('running');
    expect(result.startType).toBe('start-replication');
    expect(result.scnApplied).toBe(true);
    expect(result.effectiveStartPosition).toBe('123456789');
    const startCommand = mockDmsSend.mock.calls[1][0];
    expect(startCommand.input).toEqual({
      ReplicationTaskArn: 'arn:aws:dms:us-east-1:123456789012:task:ABC123',
      StartReplicationTaskType: 'start-replication',
      CdcStartPosition: '123456789',
    });
  });

  // The shape a CDK-created task actually has on its first start (measured on a
  // real deployment): a full record, Status 'ready', no ReplicationTaskStartDate.
  // This is NOT the empty-array case above, and it must still take
  // start-replication — resume-processing is only valid for a task that has
  // previously executed, and DMS answers it with silent data errors rather than
  // an API error.
  it('starts the task (start-replication) when the record exists but has never run', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            Status: 'ready',
            ReplicationTaskStats: {
              FullLoadProgressPercent: 0,
              TablesLoaded: 0,
            },
          },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '123456789' },
        ],
      });

    await runStartWithFakeTimers();

    const startCommand = mockDmsSend.mock.calls[1][0];
    expect(startCommand.input.StartReplicationTaskType).toBe(
      'start-replication',
    );
    expect(startCommand.input.CdcStartPosition).toBe('123456789');
  });

  it('resumes the task (resume-processing) when it has run before at the same position', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            Status: 'stopped',
            // Retained across stops — the signal that distinguishes a genuine
            // resume from a first start.
            ReplicationTaskStartDate: new Date('2026-07-30T00:00:00Z'),
            // Same SCN the store holds: nothing new to start from, so this is
            // a plain re-run/T3 resume and DMS's checkpoint is ahead.
            CdcStartPosition: '123456789',
          },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '123456789' },
        ],
      });

    const output = await runStartWithFakeTimers();

    const startCommand = mockDmsSend.mock.calls[1][0];
    expect(startCommand.input.StartReplicationTaskType).toBe(
      'resume-processing',
    );
    // resume-processing discards CdcStartPosition, so the output must not claim
    // the requested SCN took effect (I-34).
    expect((output as Exclude<typeof output, Error>).scnApplied).toBe(false);
  });

  // I-34: the case that silently lost data on a real run. The task had run
  // before, so the old code took resume-processing and DMS threw away the newer
  // SCN — replaying from a checkpoint that predates the dump this Export just
  // produced, and (past the archived-log retention window) from redo that no
  // longer exists at all.
  it('re-starts at the requested SCN when the store holds a newer one than the task last used', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            Status: 'stopped',
            ReplicationTaskStartDate: new Date('2026-07-30T00:00:00Z'),
            CdcStartPosition: '731445', // measured: the stale first-start value
          },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '123456789' },
        ],
      });

    const output = await runStartWithFakeTimers();

    const startCommand = mockDmsSend.mock.calls[1][0];
    expect(startCommand.input.StartReplicationTaskType).toBe(
      'start-replication',
    );
    expect(startCommand.input.CdcStartPosition).toBe('123456789');
    const result = output as Exclude<typeof output, Error>;
    expect(result.startType).toBe('start-replication');
    expect(result.scnApplied).toBe(true);
  });

  it('resumes rather than re-starting when the task is ahead of the recorded SCN', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            Status: 'stopped',
            ReplicationTaskStartDate: new Date('2026-07-30T00:00:00Z'),
            CdcStartPosition: '999999999', // ahead of the store's 123456789
          },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '999999999' },
        ],
      });

    await runStartWithFakeTimers();

    expect(mockDmsSend.mock.calls[1][0].input.StartReplicationTaskType).toBe(
      'resume-processing',
    );
  });

  // A checkpoint string is not an SCN and cannot be ordered against one, so
  // there is nothing to conclude from it — stay on the resume branch rather
  // than re-starting a task on a guess.
  it('resumes when the last start position is an opaque checkpoint rather than an SCN', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            Status: 'stopped',
            ReplicationTaskStartDate: new Date('2026-07-30T00:00:00Z'),
            CdcStartPosition: 'checkpoint:V1#655#00000000001877960100000100',
          },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({ ReplicationTasks: [{ Status: 'running' }] });

    await runStartWithFakeTimers();

    expect(mockDmsSend.mock.calls[1][0].input.StartReplicationTaskType).toBe(
      'resume-processing',
    );
  });

  it('throws when the task fails to reach running after starting', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'failed' }] });

    await expect(runStartDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /did not reach 'running'/,
    );
  });

  // I-34's silent-success path: StartReplicationTask succeeds, the task reports
  // `running`, and only then does DMS record that the redo it was asked for is
  // gone. Reporting this as success is what let a measured run reach cutover
  // readiness on a task that had replayed nothing.
  it('throws when DMS records a REDO-sequence failure after the task reaches running', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockResolvedValue({
        ReplicationTasks: [
          {
            Status: 'running',
            LastFailureMessage:
              "Failed to add the REDO sequence '1234' ... [1022318]",
          },
        ],
      });

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/1022318/);
    expect((output as Error).message).toMatch(/archived logs/);
  });

  it('throws when the task drops back out of running during the confirmation window', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'stopped', StopReason: 'Stop Reason FATAL_ERROR' },
        ],
      });

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/left 'running'/);
    expect((output as Error).message).toMatch(/FATAL_ERROR/);
  });
});

describe('describeCdcTaskForGate', () => {
  const TASK_ARN = 'arn:aws:dms:us-east-1:123456789012:task:ABC123';
  const answer = (task: Record<string, unknown> | undefined) =>
    mockDmsSend.mockResolvedValue({ ReplicationTasks: task ? [task] : [] });
  const describeIt = () =>
    describeCdcTaskForGate(new DatabaseMigrationServiceClient({}), TASK_ARN);

  it('adds nothing for a running task with no failure recorded', async () => {
    answer({ Status: 'running' });
    expect(await describeIt()).toBeUndefined();
  });

  it("names a running task's recorded failure, since a REDO failure can leave it running", async () => {
    answer({
      Status: 'running',
      LastFailureMessage: "Failed to add the REDO sequence '41' [1022318]",
    });
    expect(await describeIt()).toMatch(
      /as 'running', with this failure recorded \(it may be from before this run\): Failed to add the REDO sequence '41' \[1022318\]\..*CloudWatch log group/s,
    );
  });

  it('names a task that is not running, with its stop reason', async () => {
    answer({ Status: 'stopped', StopReason: 'Stop Reason FATAL_ERROR' });
    expect(await describeIt()).toMatch(
      /as 'stopped' \(stop reason: Stop Reason FATAL_ERROR\)\./,
    );
  });

  it('names a task DMS no longer lists', async () => {
    answer(undefined);
    expect(await describeIt()).toMatch(/as 'missing'/);
  });
});

describe('ensureDmsCdcRunning', () => {
  const TASK_ARN = 'arn:aws:dms:us-east-1:123456789012:task:ABC123';

  /** Answer DescribeReplicationTasks with `states` in turn (the last
   * repeats); a plain string is just the Status. StartReplicationTask
   * succeeds. */
  function taskGoesThrough(
    states: Array<string | Record<string, unknown>>,
  ): void {
    mockDmsSend.mockImplementation(async (command: { __type: string }) => {
      if (command.__type === 'StartReplicationTask') return {};
      const state = states.length > 1 ? states.shift()! : states[0];
      return {
        ReplicationTasks: [
          typeof state === 'string' ? { Status: state } : state,
        ],
      };
    });
  }
  /** What an AF1 stop, or one by hand, leaves on the task. */
  const stoppedNormally = {
    Status: 'stopped',
    StopReason: 'Stop Reason NORMAL',
  };
  const starts = () =>
    mockDmsSend.mock.calls
      .map(([command]) => command)
      .filter((command) => command.__type === 'StartReplicationTask');

  async function run(): Promise<{ resumed: boolean } | Error> {
    vi.useFakeTimers();
    try {
      const promise = ensureDmsCdcRunning(
        new DatabaseMigrationServiceClient({}),
        TASK_ARN,
      ).catch((error: unknown) => error as Error);
      await vi.runAllTimersAsync();
      return await promise;
    } finally {
      vi.useRealTimers();
    }
  }

  it('leaves a running task alone', async () => {
    taskGoesThrough(['running']);

    expect(await run()).toEqual({ resumed: false });
    expect(starts()).toHaveLength(0);
  });

  it('waits for a starting task instead of starting it again', async () => {
    taskGoesThrough(['starting', 'starting', 'running']);

    expect(await run()).toEqual({ resumed: false });
    expect(starts()).toHaveLength(0);
  });

  it("resumes a stopped task from DMS's own checkpoint, not from a start position", async () => {
    taskGoesThrough([stoppedNormally, 'starting', 'running']);

    expect(await run()).toEqual({ resumed: true });
    expect(starts()).toHaveLength(1);
    expect(starts()[0].input).toEqual({
      ReplicationTaskArn: TASK_ARN,
      StartReplicationTaskType: 'resume-processing',
    });
  });

  it('lets a stopping task finish stopping, then resumes it', async () => {
    taskGoesThrough([
      'stopping',
      'stopping',
      'stopped',
      stoppedNormally,
      'running',
    ]);

    expect(await run()).toEqual({ resumed: true });
    expect(starts()).toHaveLength(1);
  });

  it('does not restart a failed task', async () => {
    taskGoesThrough(['failed']);

    const result = await run();

    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(
      /is 'failed'.*does not restart a failed task/,
    );
    expect(starts()).toHaveLength(0);
  });

  it.each([
    [
      'an error',
      {
        Status: 'stopped',
        StopReason:
          'Last Error  Endpoint initialization failed. Stop Reason FATAL_ERROR',
        LastFailureMessage: 'Endpoint initialization failed',
      },
      /stop reason: Last Error .*FATAL_ERROR; last failure: Endpoint initialization failed/,
    ],
    [
      'low disk',
      { Status: 'stopped', StopReason: 'Stop Reason STOPPED_DUE_TO_LOW_DISK' },
      /stop reason: Stop Reason STOPPED_DUE_TO_LOW_DISK/,
    ],
    ['no recorded reason', { Status: 'stopped' }, /stop reason: none recorded/],
  ])('does not resume a task stopped by %s', async (_label, task, reason) => {
    taskGoesThrough([task]);

    const result = await run();

    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(/not by a normal stop/);
    expect((result as Error).message).toMatch(reason);
    expect(starts()).toHaveLength(0);
  });

  it('judges a stopping task by the reason its stop leaves', async () => {
    taskGoesThrough([
      'stopping',
      'stopped',
      { Status: 'stopped', StopReason: 'Stop Reason FATAL_ERROR' },
    ]);

    const result = await run();

    expect((result as Error).message).toMatch(/FATAL_ERROR/);
    expect(starts()).toHaveLength(0);
  });

  it('reports a task in any other state without touching it', async () => {
    taskGoesThrough(['modifying']);

    const result = await run();

    expect((result as Error).message).toMatch(/is 'modifying'/);
    expect(starts()).toHaveLength(0);
  });

  it('fails when the resumed task reports a new failure (an aged-out checkpoint)', async () => {
    taskGoesThrough([
      stoppedNormally,
      {
        Status: 'running',
        LastFailureMessage: "Failed to add the REDO sequence '1234' [1022318]",
      },
    ]);

    const result = await run();

    expect((result as Error).message).toMatch(/REDO sequence/);
  });

  it('does not fail a resume on the failure message an earlier, recovered failure left', async () => {
    const old = 'Last Error ORA-01555 … Task error notification received';
    taskGoesThrough([
      { ...stoppedNormally, LastFailureMessage: old },
      { Status: 'running', LastFailureMessage: old },
    ]);

    expect(await run()).toEqual({ resumed: true });
  });
});

// Stage 3-8: the endpoint is created with `dbIdentifier` as its database name,
// which is not always a service name DMS can connect to.
describe('runStartDmsCdc pointing the Source endpoint at the Export database', () => {
  const ENDPOINT_ARN = 'arn:aws:dms:us-east-1:123456789012:endpoint:SRC';

  const INSTANCE_ARN = 'arn:aws:dms:us-east-1:123456789012:rep:RI';
  const TARGET_ENDPOINT_ARN = 'arn:aws:dms:us-east-1:123456789012:endpoint:TGT';

  /** A first start, answering each DMS call by its type. `connections` are
   * the DescribeConnections answers in order; the last one repeats. */
  function dmsWith(
    endpointDatabaseName: string,
    modify: () => unknown = () => ({}),
    connections: Array<() => unknown> = [
      () => ({ Connections: [{ Status: 'successful' }] }),
    ],
    start: () => unknown = () => ({}),
  ): string[] {
    const calls: string[] = [];
    let connectionReads = 0;
    mockDmsSend.mockImplementation(async (command: { __type: string }) => {
      calls.push(command.__type);
      switch (command.__type) {
        case 'DescribeEndpoints':
          return { Endpoints: [{ DatabaseName: endpointDatabaseName }] };
        case 'ModifyEndpoint':
          return modify();
        case 'DescribeConnections':
          return connections[
            Math.min(connectionReads++, connections.length - 1)
          ]();
        case 'StartReplicationTask':
          return start();
        default: {
          const started = calls.includes('StartReplicationTask');
          return {
            ReplicationTasks: [
              started
                ? { Status: 'running', CdcStartPosition: '123456789' }
                : {
                    Status: 'ready',
                    SourceEndpointArn: ENDPOINT_ARN,
                    TargetEndpointArn: TARGET_ENDPOINT_ARN,
                    ReplicationInstanceArn: INSTANCE_ARN,
                  },
            ],
          };
        }
      }
    });
    return calls;
  }

  beforeEach(() => {
    mockGetOracleSourceDbSecret.mockResolvedValue({ connectValue: 'PDB1' });
  });

  it("sets the endpoint's database name to the secret's connectValue before starting", async () => {
    const calls = dmsWith('ORCLCDB_PDB1');

    const output = await runStartWithFakeTimers();

    expect(output).not.toBeInstanceOf(Error);
    expect(mockGetOracleSourceDbSecret).toHaveBeenCalledWith(
      'orcl-db1',
      'credentials',
      'us-east-1',
    );
    const modify = mockDmsSend.mock.calls.find(
      ([command]) => command.__type === 'ModifyEndpoint',
    )?.[0];
    expect(modify.input).toEqual({
      EndpointArn: ENDPOINT_ARN,
      DatabaseName: 'PDB1',
    });
    expect(calls.indexOf('ModifyEndpoint')).toBeLessThan(
      calls.indexOf('StartReplicationTask'),
    );
  });

  it('leaves the endpoint alone when it already names that database', async () => {
    const calls = dmsWith('PDB1');

    await runStartWithFakeTimers();

    expect(calls).not.toContain('ModifyEndpoint');
    expect(calls).not.toContain('DescribeConnections');
    expect(calls).toContain('StartReplicationTask');
  });

  // DMS refuses StartReplicationTask while its post-modify connection test is
  // still `testing`.
  it('waits for the connection test after the modify before starting', async () => {
    const calls = dmsWith('ORCLCDB_PDB1', undefined, [
      () => ({ Connections: [{ Status: 'testing' }] }),
      () => ({ Connections: [{ Status: 'testing' }] }),
      () => ({ Connections: [{ Status: 'successful' }] }),
    ]);

    const output = await runStartWithFakeTimers();

    expect(output).not.toBeInstanceOf(Error);
    const reads = calls.filter((call) => call === 'DescribeConnections');
    expect(reads).toHaveLength(3);
    expect(calls.lastIndexOf('DescribeConnections')).toBeLessThan(
      calls.indexOf('StartReplicationTask'),
    );
    expect(calls.indexOf('ModifyEndpoint')).toBeLessThan(
      calls.indexOf('DescribeConnections'),
    );
    const describe = mockDmsSend.mock.calls.find(
      ([command]) => command.__type === 'DescribeConnections',
    )?.[0];
    expect(describe.input).toEqual({
      Filters: [
        { Name: 'endpoint-arn', Values: [ENDPOINT_ARN] },
        { Name: 'replication-instance-arn', Values: [INSTANCE_ARN] },
      ],
    });
  });

  it("fails with DMS's own reason when the connection test fails, and does not start", async () => {
    const calls = dmsWith('ORCLCDB_PDB1', undefined, [
      () => ({ Connections: [{ Status: 'testing' }] }),
      () => ({
        Connections: [
          {
            Status: 'failed',
            LastFailureMessage: 'Test Endpoint failed: ORA-12514',
          },
        ],
      }),
    ]);

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/as 'PDB1'/);
    expect((output as Error).message).toMatch(/ORA-12514/);
    expect(calls).not.toContain('StartReplicationTask');
  });

  it('gives up without starting when the test never finishes', async () => {
    const calls = dmsWith('ORCLCDB_PDB1', undefined, [
      () => ({ Connections: [{ Status: 'testing' }] }),
    ]);

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/had not finished testing/);
    expect(calls).not.toContain('StartReplicationTask');
  });

  // #12-e: DMS's refusal names neither the cause nor whether the test is
  // still running; DescribeConnections has both.
  describe('when DMS refuses the start over a connection test', () => {
    const refuse = () => {
      throw Object.assign(
        new Error(
          'Test connection for replication instance ri and endpoint src should be successful for starting the replication task',
        ),
        { name: 'InvalidResourceStateFault' },
      );
    };

    it("adds the failed test's message", async () => {
      dmsWith(
        'PDB1',
        undefined,
        [
          () => ({
            Connections: [
              {
                EndpointArn: ENDPOINT_ARN,
                EndpointIdentifier: 'sourceendpoint-x',
                Status: 'failed',
                LastFailureMessage:
                  'Log Miner is not supported in Oracle PDB environment',
              },
              { EndpointArn: TARGET_ENDPOINT_ARN, Status: 'successful' },
              { EndpointArn: 'arn:other', Status: 'failed' },
            ],
          }),
        ],
        refuse,
      );

      const output = await runStartWithFakeTimers();

      expect(output).toBeInstanceOf(Error);
      const message = (output as Error).message;
      expect(message).toMatch(
        /sourceendpoint-x is failed: Log Miner is not supported in Oracle PDB environment/,
      );
      expect(message).toMatch(/should be successful/);
      expect(message).not.toMatch(/arn:other/);
      const describe = mockDmsSend.mock.calls.find(
        ([command]) => command.__type === 'DescribeConnections',
      )?.[0];
      expect(describe.input).toEqual({
        Filters: [{ Name: 'replication-instance-arn', Values: [INSTANCE_ARN] }],
      });
    });

    it('says when the test is still running', async () => {
      dmsWith(
        'PDB1',
        undefined,
        [
          () => ({
            Connections: [
              {
                EndpointArn: TARGET_ENDPOINT_ARN,
                EndpointIdentifier: 'targetendpoint-x',
                Status: 'testing',
              },
            ],
          }),
        ],
        refuse,
      );

      const output = await runStartWithFakeTimers();

      expect((output as Error).message).toMatch(
        /targetendpoint-x is still running; retry once it has finished/,
      );
    });

    it("keeps DMS's own error when the connections cannot be read", async () => {
      dmsWith(
        'PDB1',
        undefined,
        [
          () => {
            throw Object.assign(new Error('not authorized'), {
              name: 'AccessDeniedFault',
            });
          },
        ],
        refuse,
      );

      const output = await runStartWithFakeTimers();

      expect((output as Error).name).toBe('InvalidResourceStateFault');
    });

    it('leaves any other start error alone', async () => {
      const calls = dmsWith('PDB1', undefined, undefined, () => {
        throw Object.assign(new Error('throttled'), {
          name: 'ThrottlingException',
        });
      });

      const output = await runStartWithFakeTimers();

      expect((output as Error).name).toBe('ThrottlingException');
      expect(calls).not.toContain('DescribeConnections');
    });
  });

  it('says how to fix a role without dms:DescribeConnections, and does not start', async () => {
    const calls = dmsWith('ORCLCDB_PDB1', undefined, [
      () => {
        throw Object.assign(new Error('not authorized'), {
          name: 'AccessDeniedFault',
        });
      },
    ]);

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/dms:DescribeConnections/);
    expect((output as Error).message).toMatch(/orcl-db1-migration stack/);
    expect(calls).not.toContain('StartReplicationTask');
  });

  it('says how to fix a role without dms:ModifyEndpoint, and does not start', async () => {
    const calls = dmsWith('ORCLCDB_PDB1', () => {
      throw Object.assign(new Error('not authorized'), {
        name: 'AccessDeniedFault',
      });
    });

    const output = await runStartWithFakeTimers();

    expect(output).toBeInstanceOf(Error);
    expect((output as Error).message).toMatch(/dms:ModifyEndpoint/);
    expect((output as Error).message).toMatch(/orcl-db1-migration stack/);
    expect((output as Error).message).toMatch(
      /aws dms modify-endpoint --endpoint-arn arn:aws:dms:us-east-1:123456789012:endpoint:SRC --database-name PDB1/,
    );
    expect(calls).not.toContain('StartReplicationTask');
  });
});

describe('runStartDmsCdc opening identity columns for CDC', () => {
  const ALWAYS_ID = {
    owner: 'SCHEMA1',
    tableName: 'ORDERS',
    columnName: 'ID',
    generationType: 'ALWAYS',
    defaultOnNull: false,
  };

  beforeEach(() => {
    // A test that stops before the start leaves its queued DMS responses
    // behind, and clearAllMocks does not empty that queue.
    mockDmsSend.mockReset();
  });

  function neverRunThenRunning(): void {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'ready' }] })
      .mockResolvedValueOnce({})
      .mockResolvedValue({
        ReplicationTasks: [
          { Status: 'running', CdcStartPosition: '123456789' },
        ],
      });
  }

  it('opens the recorded columns before starting, and reports how many', async () => {
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    let dmsCallsWhenOpened = -1;
    mockOpenIdentityColumns.mockImplementation(async () => {
      dmsCallsWhenOpened = mockDmsSend.mock.calls.length;
    });
    neverRunThenRunning();

    const output = await runStartWithFakeTimers();

    expect(mockOpenIdentityColumns).toHaveBeenCalledWith(
      'admin/secret@target:1521/ORCL',
      [ALWAYS_ID],
    );
    // Before any DMS call, so certainly before StartReplicationTask.
    expect(dmsCallsWhenOpened).toBe(0);
    expect(output).toMatchObject({ identityColumnsOpened: 1 });
    // A record that exists is never rewritten: on a second run the Target
    // already shows BY DEFAULT ON NULL.
    expect(mockReadIdentityColumnStates).not.toHaveBeenCalled();
    expect(mockSaveIdentityColumns).not.toHaveBeenCalled();
  });

  it('records the kinds first when A2 could not, then opens them', async () => {
    mockLoadIdentityColumns.mockResolvedValue(null);
    mockReadIdentityColumnStates.mockResolvedValue([
      { ...ALWAYS_ID, startWith: 101, maxValue: 100 },
    ]);
    const order: string[] = [];
    mockSaveIdentityColumns.mockImplementation(async () => {
      order.push('save');
    });
    mockOpenIdentityColumns.mockImplementation(async () => {
      order.push('open');
    });
    neverRunThenRunning();

    await runStartWithFakeTimers();

    expect(mockSaveIdentityColumns).toHaveBeenCalledWith(
      MIGRATION_ID,
      'orcl-db1',
      [ALWAYS_ID],
    );
    expect(order).toEqual(['save', 'open']);
  });

  it('does not start CDC when the columns cannot be opened', async () => {
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    mockOpenIdentityColumns.mockRejectedValue(
      new Error(
        'Setting the identity columns to BY DEFAULT ON NULL for CDC failed: ORA-01031: insufficient privileges',
      ),
    );
    neverRunThenRunning();

    const result = await runStartWithFakeTimers();

    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(/ORA-01031/);
    expect(
      mockDmsSend.mock.calls.some(
        ([command]) => command.__type === 'StartReplicationTask',
      ),
    ).toBe(false);
  });

  it('still opens the columns when the task is found already running', async () => {
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    mockDmsSend.mockResolvedValue({
      ReplicationTasks: [{ Status: 'running', CdcStartPosition: '123456789' }],
    });

    const output = await runStartDmsCdc(MIGRATION_ID, record);

    expect(mockOpenIdentityColumns).toHaveBeenCalledTimes(1);
    expect(output).toMatchObject({
      startType: 'already-running',
      identityColumnsOpened: 1,
    });
  });
});

describe('stopDmsCdc', () => {
  it('is a no-op when the task is already stopped (idempotent success)', async () => {
    mockDmsSend.mockResolvedValueOnce({
      ReplicationTasks: [{ Status: 'stopped' }],
    });

    const output = await stopDmsCdc(MIGRATION_ID, record);

    expect(output.taskArn).toBe(
      'arn:aws:dms:us-east-1:123456789012:task:ABC123',
    );
    expect(mockDmsSend).toHaveBeenCalledTimes(1); // describe only, no stop
  });

  it('stops the task and polls until stopped', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockResolvedValueOnce({}) // StopReplicationTask
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'stopped' }] }); // poll

    await stopDmsCdc(MIGRATION_ID, record);

    const stopCommand = mockDmsSend.mock.calls[1][0];
    expect(stopCommand.__type).toBe('StopReplicationTask');
    expect(stopCommand.input).toEqual({
      ReplicationTaskArn: 'arn:aws:dms:us-east-1:123456789012:task:ABC123',
    });
  });

  // A task stopped by hand shortly before AF1's own stop: DMS refuses the
  // second stop ("… is currently not running.") while the task is still
  // 'stopping', which failed AF1 after its gate had cleared.
  it('waits for a task that is already stopping, without asking DMS to stop it again', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'stopping' }] })
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'stopped' }] }); // poll

    await stopDmsCdc(MIGRATION_ID, record);

    expect(
      mockDmsSend.mock.calls.map(([command]) => command.__type),
    ).not.toContain('StopReplicationTask');
  });

  const notRunning = () =>
    Object.assign(
      new Error(
        'Replication Task: arn:aws:dms:us-east-1:123456789012:task:ABC123 is currently not running.',
      ),
      { name: 'InvalidResourceStateFault' },
    );

  it('succeeds when the task left running between the describe and the stop, and is stopping', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockRejectedValueOnce(notRunning()) // StopReplicationTask
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'stopping' }] }) // re-read
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'stopped' }] }); // poll

    const output = await stopDmsCdc(MIGRATION_ID, record);

    expect(output.taskArn).toBe(
      'arn:aws:dms:us-east-1:123456789012:task:ABC123',
    );
  });

  it('keeps the refusal when the task is neither stopping nor stopped afterwards', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockRejectedValueOnce(notRunning())
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'failed' }] });

    await expect(stopDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /is currently not running/,
    );
  });

  it('throws when the task fails to reach stopped', async () => {
    mockDmsSend
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'running' }] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ReplicationTasks: [{ Status: 'failed' }] });

    await expect(stopDmsCdc(MIGRATION_ID, record)).rejects.toThrow(
      /did not reach 'stopped'/,
    );
  });
});

// What Configure execution settings asks before a database starts over.
describe('readLiveDmsTask', () => {
  const TASK_ARN = 'arn:aws:dms:us-east-1:123456789012:task:ABC123';

  it.each(['running', 'starting', 'stopping'])(
    'reports a task that is %s',
    async (status) => {
      mockDmsSend.mockResolvedValueOnce({
        ReplicationTasks: [{ Status: status }],
      });

      await expect(readLiveDmsTask(MIGRATION_ID, record)).resolves.toEqual({
        taskArn: TASK_ARN,
        status,
      });
    },
  );

  it.each(['stopped', 'failed', 'ready'])(
    'reports nothing for a task that is %s',
    async (status) => {
      mockDmsSend.mockResolvedValueOnce({
        ReplicationTasks: [{ Status: status }],
      });

      await expect(
        readLiveDmsTask(MIGRATION_ID, record),
      ).resolves.toBeUndefined();
    },
  );

  it('reports nothing once the migration-sync stack is gone', async () => {
    mockReadCfnStackOutputs.mockRejectedValueOnce(
      Object.assign(
        new Error('Stack with id orcl-db1-migration-sync does not exist'),
        {
          name: 'ValidationError',
        },
      ),
    );

    await expect(
      readLiveDmsTask(MIGRATION_ID, record),
    ).resolves.toBeUndefined();
    expect(mockDmsSend).not.toHaveBeenCalled();
  });

  it('throws when it cannot tell', async () => {
    mockReadCfnStackOutputs.mockRejectedValueOnce(
      Object.assign(new Error('User is not authorized'), {
        name: 'AccessDenied',
      }),
    );

    await expect(readLiveDmsTask(MIGRATION_ID, record)).rejects.toThrow(
      /not authorized/,
    );
  });
});

describe('getDmsTaskIdentifiers', () => {
  it('resolves the task dimension from the ARN resource ID and, via a second call, the instance identifier', async () => {
    // Shaped like a real generated-stack task: CloudFormation names it
    // `rt-replicationtask-…` while the ARN ends in the stack's
    // resourceIdentifier. CloudWatch publishes under the latter.
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            ReplicationTaskIdentifier: 'rt-replicationtask-uzoxqjrmlh9xwd22',
            ReplicationInstanceArn:
              'arn:aws:dms:us-east-1:123456789012:rep:INST123',
          },
        ],
      })
      .mockResolvedValueOnce({
        ReplicationInstances: [
          { ReplicationInstanceIdentifier: 'my-instance' },
        ],
      });

    const client = new DatabaseMigrationServiceClient({});
    const result = await getDmsTaskIdentifiers(
      client,
      'arn:aws:dms:us-east-1:123456789012:task:optc-cdc-only',
    );

    expect(result).toEqual({
      replicationTaskIdentifier: 'optc-cdc-only',
      replicationInstanceIdentifier: 'my-instance',
    });
  });

  it('throws when the ARN is not a DMS task ARN', async () => {
    mockDmsSend.mockResolvedValueOnce({
      ReplicationTasks: [
        {
          ReplicationTaskIdentifier: 'my-task',
          ReplicationInstanceArn:
            'arn:aws:dms:us-east-1:123456789012:rep:INST123',
        },
      ],
    });

    const client = new DatabaseMigrationServiceClient({});
    await expect(
      getDmsTaskIdentifiers(
        client,
        'arn:aws:dms:us-east-1:123456789012:rep:INST123',
      ),
    ).rejects.toThrow(/Could not resolve identifiers/);
  });

  it('throws when the task cannot be found', async () => {
    mockDmsSend.mockResolvedValueOnce({ ReplicationTasks: [] });

    const client = new DatabaseMigrationServiceClient({});
    await expect(
      getDmsTaskIdentifiers(
        client,
        'arn:aws:dms:us-east-1:123456789012:task:ABC123',
      ),
    ).rejects.toThrow(/Could not resolve identifiers/);
  });

  it('throws when the replication instance cannot be found', async () => {
    mockDmsSend
      .mockResolvedValueOnce({
        ReplicationTasks: [
          {
            ReplicationTaskIdentifier: 'my-task',
            ReplicationInstanceArn:
              'arn:aws:dms:us-east-1:123456789012:rep:INST123',
          },
        ],
      })
      .mockResolvedValueOnce({ ReplicationInstances: [] });

    const client = new DatabaseMigrationServiceClient({});
    await expect(
      getDmsTaskIdentifiers(
        client,
        'arn:aws:dms:us-east-1:123456789012:task:ABC123',
      ),
    ).rejects.toThrow(/Could not resolve replication instance identifier/);
  });
});
