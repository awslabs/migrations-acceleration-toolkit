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

const { mockGetTargetDbSecret } = vi.hoisted(() => ({
  mockGetTargetDbSecret: vi.fn(),
}));
vi.mock('./target-db-secret.js', () => ({
  getTargetDbSecret: mockGetTargetDbSecret,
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

// The identity-column record taken after the Import (identity-columns.ts has
// its own tests); mocked so the SQL scripts below stay about the Import.
const { mockReadIdentityColumnStates, mockSaveIdentityColumns } = vi.hoisted(
  () => ({
    mockReadIdentityColumnStates: vi.fn(),
    mockSaveIdentityColumns: vi.fn(),
  }),
);
vi.mock('./identity-columns.js', () => ({
  readIdentityColumnStates: mockReadIdentityColumnStates,
  toIdentityColumn: (s: Record<string, unknown>) => ({
    owner: s.owner,
    tableName: s.tableName,
    columnName: s.columnName,
    generationType: s.generationType,
    defaultOnNull: s.defaultOnNull,
  }),
}));
vi.mock('./identity-column-store.js', () => ({
  saveIdentityColumns: mockSaveIdentityColumns,
}));
vi.mock('./resolve-record.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resolve-record.js')>()),
  resolveMigrationSchemas: () => ['SCHEMA1'],
}));

const { mockS3Send } = vi.hoisted(() => ({ mockS3Send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn().mockImplementation(function () {
    return { send: mockS3Send };
  }),
  HeadObjectCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'HeadObject', input };
  }),
  GetObjectCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'GetObject', input };
  }),
}));

import { runImportToRds } from './import-to-rds.js';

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
    executionMode: 'hybrid',
    workerPlacement: 'option-a',
    targetAwsAccountId: '123456789012',
    ...overrides,
  } as IMigrationExecutionSettings;
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks does NOT drain a mockResolvedValueOnce queue, so a test that
  // ends early (before its whole script is consumed) leaks the remainder into
  // whichever test runs next — and the symptom lands there rather than here.
  // Reset is what empties the queue.
  mockRunSqlInline.mockReset();
  // The Target credential probe (I-23) is the first SQL every Target-side task
  // runs, so it consumes the head of the queue. Queued here, before each test
  // body appends its own script, so the tests keep describing only the calls
  // they are actually about. Tests asserting on call counts include this one.
  mockRunSqlInline.mockResolvedValueOnce({
    stdout: '1',
    stderr: '',
    exitCode: 0,
    errors: [],
  });
  useRecord(makeRecord());
  mockLoadExecutionSettings.mockResolvedValue(makeSettings());
  mockLoadOrCreateExternalId.mockResolvedValue('ext-id-1');
  mockAssumeExecutorRole.mockReturnValue('credentials' as never);
  mockGetTargetDbSecret.mockResolvedValue({
    username: 'admin',
    password: 'secret',
  });
  mockGetOracleSourceDbSecret.mockResolvedValue({
    host: 'source.example.com',
    port: 1521,
    connectType: 'SERVICE_NAME',
    connectValue: 'ORCL',
    username: 'mat_export',
    password: 'secret',
  });
  mockReadIdentityColumnStates.mockResolvedValue([]);
  mockSaveIdentityColumns.mockResolvedValue(undefined);
  mockReadCfnStackOutputs.mockResolvedValue({
    EndpointAddress: 'target.example.com',
    EndpointPort: '1521',
  });
  mockS3Send.mockImplementation((command: { __type: string }) => {
    if (command.__type === 'GetObject') {
      return Promise.resolve({
        Body: { transformToString: async () => 'deadbeef' },
      });
    }
    return Promise.resolve({});
  });
});

describe('runImportToRds', () => {
  it('throws when targetAwsAccountId is not configured', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ targetAwsAccountId: undefined }),
    );

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /targetAwsAccountId/,
    );
  });

  it('throws when the manifest is missing from S3', async () => {
    mockS3Send.mockImplementation((command: { __type: string }) => {
      if (command.__type === 'GetObject') {
        return Promise.resolve({ Body: undefined });
      }
      return Promise.resolve({});
    });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /Manifest/,
    );
  });

  // A HEAD 404 carries no error code, so the SDK names it `NotFound` with the
  // message `UnknownError` (measured on AWS).
  it('names the missing dump file instead of UnknownError', async () => {
    mockS3Send.mockImplementation((command: { __type: string }) => {
      if (command.__type === 'HeadObject') {
        return Promise.reject(
          Object.assign(new Error('UnknownError'), {
            name: 'NotFound',
            $metadata: { httpStatusCode: 404 },
          }),
        );
      }
      return Promise.resolve({});
    });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /No dump file at s3:\/\/orcl-db1-landing-123456789012\/orcl-db1-.*\.dmp/,
    );
  });

  it('downloads via rdsadmin_s3_tasks, polls, imports, and cleans up', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // download_from_s3 kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // task poll
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // import kickoff
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // import status poll
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // Target FREMOVE of the .dmp
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // Target FREMOVE of the .sha256

    const output = await runImportToRds(MIGRATION_ID, record);
    // 6 Import steps + the credential probe + the Source dump removal.
    expect(mockRunSqlInline).toHaveBeenCalledTimes(8);
    expect(mockReadCfnStackOutputs).toHaveBeenCalledWith(
      'orcl-db1-rds',
      'credentials',
      'us-east-1',
    );
    // The id the operator needs to find BDUMP/dbtask-<id>.log.
    expect(output.s3DownloadTaskId).toBe('12345');
  });

  it('removes both the .dmp and the .sha256 manifest from the Target', async () => {
    const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
    mockRunSqlInline
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
      .mockResolvedValueOnce(ok) // import kickoff
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:COMPLETED' })
      .mockResolvedValueOnce(ok) // Target FREMOVE of the .dmp
      .mockResolvedValueOnce(ok) // Target FREMOVE of the .sha256
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_FREMOVE:REMOVED' }); // Source FREMOVE

    await runImportToRds(MIGRATION_ID, record);

    const targetRemovals = mockRunSqlInline.mock.calls
      .filter((c) => !String(c[0]).startsWith('mat_export/'))
      .map((c) => String(c[1]))
      .filter((sql) => sql.includes('UTL_FILE.FREMOVE'));
    expect(targetRemovals).toHaveLength(2);
    expect(targetRemovals[0]).toMatch(/'orcl-db1-[^']*\.dmp'\)/);
    expect(targetRemovals[1]).toMatch(/'orcl-db1-[^']*\.dmp\.sha256'\)/);
  });

  it('reports no warnings for a clean Import', async () => {
    useRecord(makeRecord({ recMigrationStrategy: 'oracle-data-pump' }));
    const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
    mockRunSqlInline
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:COMPLETED' })
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce(ok) // Target FREMOVE of the .sha256
      .mockResolvedValueOnce({ ...ok, stdout: 'MAT_FREMOVE:REMOVED' }); // Source FREMOVE

    const output = await runImportToRds(MIGRATION_ID, record);
    expect(output.warnings).toBeUndefined();
  });

  describe('recording the identity columns after the Import', () => {
    function scriptSuccessfulImport(): void {
      const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
      mockRunSqlInline
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:COMPLETED' })
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce(ok) // Target FREMOVE of the .sha256
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_FREMOVE:REMOVED' }); // Source FREMOVE
    }

    it("records each column's kind as the Import left it", async () => {
      scriptSuccessfulImport();
      mockReadIdentityColumnStates.mockResolvedValue([
        {
          owner: 'SCHEMA1',
          tableName: 'ORDERS',
          columnName: 'ID',
          generationType: 'ALWAYS',
          defaultOnNull: false,
          startWith: 101,
          maxValue: 100,
        },
      ]);

      const output = await runImportToRds(MIGRATION_ID, record);

      expect(mockReadIdentityColumnStates).toHaveBeenCalledWith(
        expect.any(String),
        ['SCHEMA1'],
      );
      expect(mockSaveIdentityColumns).toHaveBeenCalledWith(
        MIGRATION_ID,
        'orcl-db1',
        [
          {
            owner: 'SCHEMA1',
            tableName: 'ORDERS',
            columnName: 'ID',
            generationType: 'ALWAYS',
            defaultOnNull: false,
          },
        ],
      );
      expect(output.warnings).toBeUndefined();
    });

    it('still succeeds, with a warning, when the columns cannot be read — the data is loaded', async () => {
      scriptSuccessfulImport();
      mockReadIdentityColumnStates.mockRejectedValue(
        new Error(
          'Reading the identity columns on the Target failed: ORA-00942',
        ),
      );

      const output = await runImportToRds(MIGRATION_ID, record);
      expect(mockSaveIdentityColumns).not.toHaveBeenCalled();
      expect(output.warnings).toEqual([
        expect.stringMatching(
          /Could not record the identity columns' kinds.*ORA-00942.*Start syncing changes to the target/,
        ),
      ]);
    });
  });

  // I-8: the Import runs at TABLE_EXISTS_ACTION=SKIP, so a Target that already
  // holds these tables produces a mixed old/new Target that reports success.
  it('marks the Import as started right before the Import job is issued', async () => {
    const markImportStarted = vi.fn(async () => {
      // Nothing has been issued to DataPump yet: the credential probe and the
      // two S3 download steps, and no import kickoff.
      expect(mockRunSqlInline).toHaveBeenCalledTimes(3);
    });
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    await runImportToRds(MIGRATION_ID, record, { markImportStarted });

    expect(markImportStarted).toHaveBeenCalledTimes(1);
  });

  it('does not mark the Import as started when it refuses to start', async () => {
    useRecord(makeRecord({ migrationSchemas: ['MATSCHEMA'] }));
    mockRunSqlInline.mockResolvedValueOnce({
      stdout: 'MAT_TARGET_SCHEMA:MATSCHEMA:42',
      stderr: '',
      exitCode: 0,
      errors: [],
    });
    const markImportStarted = vi.fn(async () => {});

    await expect(
      runImportToRds(MIGRATION_ID, record, { markImportStarted }),
    ).rejects.toThrow(/MATSCHEMA/);
    expect(markImportStarted).not.toHaveBeenCalled();
  });

  it('refuses to import into a Target whose schemas already hold tables', async () => {
    useRecord(makeRecord({ migrationSchemas: ['MATSCHEMA'] }));
    mockRunSqlInline.mockResolvedValueOnce({
      stdout: 'MAT_TARGET_SCHEMA:MATSCHEMA:42',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /MATSCHEMA \(42 table\(s\)\)/,
    );
    // The check has to happen before the job starts — after it, DataPump
    // reports the collisions through the same channel as benign warnings. Two
    // calls: the credential probe, then this check, and nothing else.
    expect(mockRunSqlInline).toHaveBeenCalledTimes(2);
  });

  // A bare CREATE USER with no objects is what DataPump wants, not a conflict.
  it('proceeds when the Target schema exists but owns no tables', async () => {
    useRecord(makeRecord({ migrationSchemas: ['MATSCHEMA'] }));
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TARGET_SCHEMA:MATSCHEMA:0',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    const output = await runImportToRds(MIGRATION_ID, record);
  });

  it('throws when the Import kickoff reports ORA errors', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'ORA-31693: table data object failed to load/unload',
        stderr: '',
        exitCode: 1,
        errors: [
          {
            code: 'ORA-31693',
            message: 'table data object failed to load/unload',
          },
        ],
      });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /ORA-31693/,
    );
  });

  // Measured against the real RDS 19c Target: a 23c-format dump fails ADD_FILE
  // with a bare ORA-39001 that names neither the argument nor the cause.
  it('explains an ORA-39001 caused by a dump newer than the Target', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 1,
        errors: [{ code: 'ORA-39001', message: 'invalid argument value' }],
      })
      // The diagnostic read of the dump header.
      .mockResolvedValueOnce({
        stdout: 'MAT_DUMP_VERSION:23.06.00.00.00\nMAT_DUMP_TARGET_VERSION:19\n',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /23\.06\.00\.00\.00[\s\S]*19c/,
    );
  });

  it('keeps the raw error when the dump header does not explain it', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 1,
        errors: [{ code: 'ORA-39001', message: 'invalid argument value' }],
      })
      // Header unreadable — a truncated download, say. A guess must not
      // displace the actual Oracle error.
      .mockResolvedValueOnce({
        stdout: 'MAT_DUMP_INFO_ERROR:ORA-39142\nMAT_DUMP_TARGET_VERSION:19\n',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    const err = await runImportToRds(MIGRATION_ID, record).catch(
      (e: Error) => e,
    );
    expect((err as Error).message).toContain('ORA-39001');
    expect((err as Error).message).not.toContain('at or above');
  });

  // A schema-sized Import routinely finishes inside one 10s poll interval, and
  // DBMS_DATAPUMP drops the job the moment it does — so NOT RUNNING is the
  // normal report for a *successful* Import, not a failure.
  it('treats NOT RUNNING as success when the log says the job completed', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:NOT RUNNING',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_LOG_OUTCOME:COMPLETED',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // Target FREMOVE of the .sha256
      .mockResolvedValueOnce({
        stdout: 'MAT_FREMOVE:REMOVED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // Source FREMOVE

    const output = await runImportToRds(MIGRATION_ID, record);
    expect(output.warnings).toBeUndefined();
  });

  describe('removing the Source dump after the Import', () => {
    const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
    let sourceRemoval = { ...ok, stdout: 'MAT_FREMOVE:REMOVED' };
    beforeEach(() => {
      sourceRemoval = { ...ok, stdout: 'MAT_FREMOVE:REMOVED' };
    });
    const queueImport = () =>
      mockRunSqlInline
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
        .mockResolvedValueOnce(ok) // import kickoff
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_JOB_STATE:COMPLETED' })
        .mockResolvedValueOnce(ok) // Target FREMOVE
        .mockResolvedValueOnce(ok) // Target FREMOVE of the .sha256
        .mockResolvedValueOnce(sourceRemoval); // Source FREMOVE
    const sourceCalls = () =>
      mockRunSqlInline.mock.calls.filter((c) =>
        String(c[0]).startsWith('mat_export/'),
      );

    it('Hybrid mode: removes the dump from the Source', async () => {
      queueImport();

      await runImportToRds(MIGRATION_ID, record);

      expect(sourceCalls()).toHaveLength(1);
      expect(String(sourceCalls()[0][1])).toContain(
        "UTL_FILE.FREMOVE('DATA_PUMP_DIR', 'orcl-db1-",
      );
    });

    it('reports no warning when the dump is already gone', async () => {
      sourceRemoval = { ...ok, stdout: 'MAT_FREMOVE:ABSENT' };
      queueImport();

      const output = await runImportToRds(MIGRATION_ID, record);

      expect(output.warnings).toBeUndefined();
    });

    it('warns when FREMOVE itself fails', async () => {
      sourceRemoval = {
        ...ok,
        stdout: 'MAT_FREMOVE:FAILED:ORA-29289: directory access denied',
      };
      queueImport();

      const output = await runImportToRds(MIGRATION_ID, record);

      expect(output.warnings).toEqual([
        expect.stringMatching(/ORA-29289.*remove it by hand/),
      ]);
    });

    it('warns when sqlplus never ran the block (a failed login)', async () => {
      sourceRemoval = {
        ...ok,
        stdout: 'ERROR:\nORA-01017: invalid username/password; logon denied',
      };
      queueImport();

      const output = await runImportToRds(MIGRATION_ID, record);

      expect(output.warnings).toEqual([
        expect.stringMatching(/ORA-01017.*remove it by hand/),
      ]);
    });

    it('reports a warning instead of failing when the Source cannot be reached', async () => {
      mockGetOracleSourceDbSecret.mockRejectedValue(
        new Error('secret not found'),
      );
      queueImport();

      const output = await runImportToRds(MIGRATION_ID, record);

      expect(output.warnings).toEqual([
        expect.stringContaining('remove it by hand'),
      ]);
    });
  });

  // Measured: a 19c Target rejects the 23c-only DB_DEVELOPER_ROLE in the dump's
  // ROLE_GRANT, so DataPump reports "completed with 1 error(s)" even though all
  // rows arrived. Failing here would block a migration that actually worked.
  it('reports COMPLETED_WITH_ERRORS as success plus warnings', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:NOT RUNNING',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_LOG_OUTCOME:COMPLETED_WITH_ERRORS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout:
          "MAT_IMPORT_ERROR:ORA-39083: Object type ROLE_GRANT failed to create with error:\nMAT_IMPORT_ERROR:ORA-01924: role 'DB_DEVELOPER_ROLE' not granted or does not exist\n",
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      }) // Target FREMOVE of the .sha256
      .mockResolvedValueOnce({
        stdout: 'MAT_FREMOVE:REMOVED',
        stderr: '',
        exitCode: 0,
        errors: [],
      }); // Source FREMOVE

    const output = await runImportToRds(MIGRATION_ID, record);
    expect(output.warnings).toHaveLength(2);
    expect(output.warnings?.[1]).toContain('DB_DEVELOPER_ROLE');
  });

  it('still fails when the log cannot confirm the Import ran', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_ID:12345',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_TASK_STATE:SUCCESS',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_JOB_STATE:NOT RUNNING',
        stderr: '',
        exitCode: 0,
        errors: [],
      })
      .mockResolvedValueOnce({
        stdout: 'MAT_LOG_OUTCOME:NO_LOG',
        stderr: '',
        exitCode: 0,
        errors: [],
      });

    await expect(runImportToRds(MIGRATION_ID, record)).rejects.toThrow(
      /log: NO_LOG/,
    );
  });

  it('gives up after 5 status queries in a row do not answer', async () => {
    vi.useFakeTimers();
    try {
      const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
      mockRunSqlInline
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
        .mockResolvedValueOnce(ok) // import kickoff
        .mockRejectedValue(new Error('sqlplus timed out after 60000ms'));

      const run = runImportToRds(MIGRATION_ID, record);
      const assertion = expect(run).rejects.toThrow(/Import is not idempotent/);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await assertion;
    } finally {
      vi.useRealTimers();
      mockRunSqlInline.mockReset();
    }
  });

  describe('a job that sits IDLING with no worker for 5 minutes', () => {
    const ok = { stdout: '', stderr: '', exitCode: 0, errors: [] };
    const isStop = (sql: string) =>
      sql.includes('STOP_JOB(h1, 1, 0)') && !sql.includes('DBMS_DATAPUMP.OPEN');
    let stops: unknown[][] = [];
    const runUntilStopped = async (afterStop: () => Promise<unknown>) => {
      let stopped = false;
      mockRunSqlInline
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_ID:12345' })
        .mockResolvedValueOnce({ ...ok, stdout: 'MAT_TASK_STATE:SUCCESS' })
        .mockResolvedValueOnce(ok) // import kickoff
        .mockImplementation(async (_c: string, sql: string) => {
          if (isStop(sql)) {
            stopped = true;
            return ok;
          }
          return stopped
            ? afterStop()
            : { ...ok, stdout: 'MAT_JOB_STATE:IDLING\nMAT_JOB_SESSIONS:2,1' };
        });
      vi.useFakeTimers();
      try {
        const run = runImportToRds(MIGRATION_ID, record).catch((e: Error) => e);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        const err = (await run) as Error;
        stops = mockRunSqlInline.mock.calls.filter((c) => isStop(String(c[1])));
        return err;
      } finally {
        vi.useRealTimers();
        mockRunSqlInline.mockReset();
      }
    };

    it('stops it with a timeout, checks it is gone, and says to drop the schemas', async () => {
      const err = await runUntilStopped(async () => ({
        ...ok,
        stdout: 'MAT_JOB_ABSENT',
      }));

      expect(err.message).toMatch(/MAT stopped it\./);
      expect(err.message).toMatch(/partially loaded: drop them/);
      expect(stops).toHaveLength(1);
      expect(stops[0][2]).toEqual({ timeout: 60_000 });
    });

    it('warns against dropping the schemas while the job may still be there', async () => {
      const err = await runUntilStopped(async () => {
        throw new Error('sqlplus timed out after 60000ms');
      });

      expect(err.message).toMatch(/could not confirm that it stopped/);
      expect(err.message).toMatch(
        /Do NOT drop the Target schemas or re-run Import/,
      );
      expect(err.message).toMatch(/once the job is gone, drop them/);
      expect(err.message).not.toMatch(/MAT stopped it/);
    });
  });
});
