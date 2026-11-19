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
vi.mock('./resolve-record.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resolve-record.js')>()),
  // The real implementation — the point of these tests is that AF3 uses the
  // record's migrationSchemas rather than its dbIdentifier.
  resolveMigrationSchemas: (record: { migrationSchemas?: string[] }) => {
    const schemas = (record.migrationSchemas ?? [])
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (schemas.length === 0) throw new Error('no migrationSchemas');
    return schemas;
  },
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

// The identity columns' Target reads and restore (identity-columns.ts has its
// own tests); mocked so the runSqlInline scripts below keep describing the
// row-count, checksum, sequence and PK reads. The pure helpers stay real.
const {
  mockLoadIdentityColumns,
  mockReadIdentityColumnStates,
  mockRestoreIdentityColumns,
} = vi.hoisted(() => ({
  mockLoadIdentityColumns: vi.fn(),
  mockReadIdentityColumnStates: vi.fn(),
  mockRestoreIdentityColumns: vi.fn(),
}));
vi.mock('./identity-column-store.js', () => ({
  loadIdentityColumns: mockLoadIdentityColumns,
}));
vi.mock('./identity-columns.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./identity-columns.js')>()),
  readIdentityColumnStates: mockReadIdentityColumnStates,
  restoreIdentityColumns: mockRestoreIdentityColumns,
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

import { runDataValidation } from './data-validation.js';

function makeRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'ORCL_SCHEMA1',
    targetAWSRegion: 'us-east-1',
    migrationSchemas: ['SCHEMA1'],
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

const TARGET_ROW_COUNTS =
  'MAT_ROWCOUNT:SCHEMA1.ORDERS=100\nMAT_ROWCOUNT:SCHEMA1.CUSTOMERS=50\n';
const TARGET_CHECKSUMS =
  'MAT_CHECKSUM:SCHEMA1.ORDERS=111\nMAT_CHECKSUM:SCHEMA1.CUSTOMERS=222\n';
const TARGET_SEQUENCES = 'MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=100,1\n';
const TARGET_PK =
  'MAT_PK:SCHEMA1.ORDERS=0,1,1\nMAT_PK:SCHEMA1.CUSTOMERS=0,1,1\n';

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks leaves a mockResolvedValueOnce queue intact, so a test that
  // stops before consuming its whole script would leak the rest into the next
  // test — where the symptom appears, far from the cause. Reset empties it.
  mockRunSqlInline.mockReset();
  // The Target credential probe (I-23) runs first, ahead of every Target read.
  mockRunSqlInline.mockResolvedValueOnce({
    stdout: '1',
    stderr: '',
    exitCode: 0,
    errors: [],
  });
  // Anything a test does not script — the sequence restarts at the end, in
  // most tests — succeeds with no output.
  mockRunSqlInline.mockResolvedValue({
    stdout: '',
    stderr: '',
    exitCode: 0,
    errors: [],
  });
  // No identity columns unless a test says otherwise.
  mockLoadIdentityColumns.mockResolvedValue([]);
  mockReadIdentityColumnStates.mockResolvedValue([]);
  mockRestoreIdentityColumns.mockResolvedValue(undefined);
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
  mockReadCfnStackOutputs.mockResolvedValue({
    EndpointAddress: 'target.example.com',
    EndpointPort: '1521',
    DatabaseName: 'ORCL',
  });
});

function stdout(text: string) {
  return { stdout: text, stderr: '', exitCode: 0, errors: [] };
}

describe('runDataValidation', () => {
  it('throws when targetAwsAccountId is not configured', async () => {
    mockLoadExecutionSettings.mockResolvedValue(
      makeSettings({ targetAwsAccountId: undefined }),
    );

    await expect(runDataValidation(MIGRATION_ID, record)).rejects.toThrow(
      /targetAwsAccountId/,
    );
  });

  it('Hybrid mode: reads Source and Target directly and reports a match', async () => {
    // Target reads (4 calls), then Source reads (3 calls) — same values on
    // both sides so everything matches.
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.overallPassed).toBe(true);
    expect(output.rowCountResults).toEqual([
      {
        tableName: 'SCHEMA1.ORDERS',
        sourceCount: 100,
        targetCount: 100,
        match: true,
      },
      {
        tableName: 'SCHEMA1.CUSTOMERS',
        sourceCount: 50,
        targetCount: 50,
        match: true,
      },
    ]);
    // Restarted even though it is level with the Source: every sequence is,
    // as the AWS cutover procedure does.
    expect(output.sequenceAdjustments).toEqual([
      {
        sequenceName: 'SCHEMA1.ORDERS_SEQ',
        sourceLastNumber: '100',
        targetLastNumberBefore: '100',
        targetLastNumberAfter: '101',
        missingOnTarget: false,
        adjusted: true,
      },
    ]);
  });

  it("Hybrid mode: runs only the Source reads under the Source host's slot", async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));
    const withSourceHost = vi.fn(async <T>(work: () => Promise<T>) => {
      // The credential probe and the 4 Target reads are already done.
      expect(mockRunSqlInline).toHaveBeenCalledTimes(5);
      const result = await work();
      expect(mockRunSqlInline).toHaveBeenCalledTimes(8);
      return result;
    });

    const output = await runDataValidation(MIGRATION_ID, record, {
      withSourceHost,
    });

    expect(withSourceHost).toHaveBeenCalledTimes(1);
    expect(output.overallPassed).toBe(true);
  });

  it('Hybrid mode: reports a mismatch when row counts differ', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(
        stdout(
          'MAT_ROWCOUNT:SCHEMA1.ORDERS=99\nMAT_ROWCOUNT:SCHEMA1.CUSTOMERS=50\n',
        ),
      )
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.overallPassed).toBe(false);
    const orders = output.rowCountResults.find(
      (r) => r.tableName === 'SCHEMA1.ORDERS',
    );
    expect(orders?.match).toBe(false);
    expect(orders?.sourceCount).toBe(99);
    expect(orders?.targetCount).toBe(100);
  });

  it('restarts a Target sequence that trails Source one past the Source', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout('MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=50,1\n')) // Target trails
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES)) // Source at 100
      .mockResolvedValueOnce(stdout('')); // buildRestartSequenceSql call

    const output = await runDataValidation(MIGRATION_ID, record);

    const adjustment = output.sequenceAdjustments[0];
    expect(adjustment.adjusted).toBe(true);
    expect(adjustment.targetLastNumberBefore).toBe('50');
    // Deliberately one past Source: last_number is the on-disk high-water mark,
    // already ahead of what the Source has issued, so clearing it is what avoids
    // collisions — landing level with a cached value does not.
    expect(adjustment.targetLastNumberAfter).toBe('101');
    expect(adjustment.missingOnTarget).toBe(false);
    // 1 credential probe + 4 target reads + 3 source reads + 1 restart call = 9
    expect(mockRunSqlInline).toHaveBeenCalledTimes(9);
    expect(mockRunSqlInline.mock.calls[8][1]).toContain(
      'ALTER SEQUENCE "SCHEMA1"."ORDERS_SEQ" RESTART START WITH 101;',
    );
  });

  it('restarts a Target sequence that is ahead of the Source back to one past it', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout('MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=2441,1\n')) // Target ahead
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES)); // Source at 100

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.sequenceAdjustments[0]).toMatchObject({
      targetLastNumberBefore: '2441',
      targetLastNumberAfter: '101',
      adjusted: true,
    });
    expect(output.overallPassed).toBe(true);
  });

  it('restarts a sequence past 2^53 at its exact value + 1', async () => {
    // A JS number would round 20261109123456001234 to …000000 and restart the
    // Target 1234 below the Source.
    const big = 'MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=20261109123456001234,1\n';
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(big))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(big))
      .mockResolvedValueOnce(stdout('')); // buildRestartSequenceSql call

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(mockRunSqlInline.mock.calls[8][1]).toContain(
      'ALTER SEQUENCE "SCHEMA1"."ORDERS_SEQ" RESTART START WITH 20261109123456001235;',
    );
    expect(output.sequenceAdjustments[0]).toMatchObject({
      sourceLastNumber: '20261109123456001234',
      targetLastNumberBefore: '20261109123456001234',
      targetLastNumberAfter: '20261109123456001235',
      adjusted: true,
    });
    expect(output.overallPassed).toBe(true);
  });

  it.each([
    // CACHE 20 after issuing 1000 to 998: 997 to 981 are still cached, 980 is
    // the next to be cached, so one past it downward is 979.
    ['a descending sequence', '980,-1', '979'],
    // Below zero the line used to fail the parse and the sequence was skipped.
    ['a sequence below zero', '-21,-1', '-22'],
    ['an ascending sequence below zero', '-980,1', '-979'],
  ])(
    'restarts %s one past last_number in its own direction',
    async (_name, line, restartAt) => {
      const seq = `MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=${line}\n`;
      mockRunSqlInline
        .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
        .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
        .mockResolvedValueOnce(stdout(seq))
        .mockResolvedValueOnce(stdout(TARGET_PK))
        .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
        .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
        .mockResolvedValueOnce(stdout(seq))
        .mockResolvedValueOnce(stdout('')); // buildRestartSequenceSql call

      const output = await runDataValidation(MIGRATION_ID, record);

      expect(mockRunSqlInline.mock.calls[8][1]).toContain(
        `ALTER SEQUENCE "SCHEMA1"."ORDERS_SEQ" RESTART START WITH ${restartAt};`,
      );
      expect(output.sequenceAdjustments).toHaveLength(1);
      expect(output.sequenceAdjustments[0]).toMatchObject({
        targetLastNumberAfter: restartAt,
        adjusted: true,
      });
    },
  );

  it('leaves every sequence alone when a row count differs, and says why', async () => {
    // Rows written on the Target alone take the Target sequence's numbers;
    // moving the sequence back to the Source's value would collide with them.
    mockRunSqlInline
      .mockResolvedValueOnce(
        stdout(
          'MAT_ROWCOUNT:SCHEMA1.ORDERS=130\nMAT_ROWCOUNT:SCHEMA1.CUSTOMERS=50\n',
        ),
      )
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout('MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=441,1\n'))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.sequenceAdjustments[0]).toEqual({
      sequenceName: 'SCHEMA1.ORDERS_SEQ',
      sourceLastNumber: '100',
      targetLastNumberBefore: '441',
      targetLastNumberAfter: '441',
      missingOnTarget: false,
      adjusted: false,
      skippedReason: 'row-count-mismatch',
    });
    // 1 credential probe + 4 target reads + 3 source reads, no restart
    expect(mockRunSqlInline).toHaveBeenCalledTimes(8);
    expect(output.overallPassed).toBe(false);
  });

  it('restarts sequences when only a checksum differs', async () => {
    // A checksum compares row contents, which says nothing about extra rows —
    // and a table whose checksum cannot be computed would otherwise hold
    // every sequence back.
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(
        stdout(
          'MAT_CHECKSUM:SCHEMA1.ORDERS=111\nMAT_CHECKSUM_ERROR:SCHEMA1.CUSTOMERS=ORA-932\n',
        ),
      )
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.sequenceAdjustments[0].adjusted).toBe(true);
    expect(output.overallPassed).toBe(false);
  });

  it('fails the task when a restart does not apply', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce({
        stdout: '',
        stderr: '',
        exitCode: 1,
        errors: [{ code: 'ORA-01031', message: 'insufficient privileges' }],
      });

    await expect(runDataValidation(MIGRATION_ID, record)).rejects.toThrow(
      /Restarting sequence SCHEMA1\.ORDERS_SEQ on the Target failed: ORA-01031/,
    );
  });

  it('reports a sequence missing from the Target instead of advancing it', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout('')) // Target has no sequences at all
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES)); // Source has ORDERS_SEQ

    const output = await runDataValidation(MIGRATION_ID, record);

    const adjustment = output.sequenceAdjustments[0];
    expect(adjustment.missingOnTarget).toBe(true);
    expect(adjustment.adjusted).toBe(false);
    expect(adjustment.targetLastNumberBefore).toBeNull();
    expect(adjustment.targetLastNumberAfter).toBeNull();
    // ALTER SEQUENCE on a name that does not exist raises ORA-02289, and this
    // call site does not inspect the result — so it must not be attempted.
    // 1 credential probe + 4 target reads + 3 source reads, no advance = 8
    expect(mockRunSqlInline).toHaveBeenCalledTimes(8);
    // A Source sequence absent from the Target means the schema did not import
    // completely; the DBA has to see that before releasing in UF4.
    expect(output.overallPassed).toBe(false);
  });

  it('fails validation for a table whose checksum could not be computed on either side', async () => {
    // A wide table errors identically on both sides, so neither emits a
    // MAT_CHECKSUM line. Keying the comparison off successful reads alone would
    // drop the table from the report and leave overallPassed true — an
    // unverified table indistinguishable from a matching one.
    const bothSidesError =
      'MAT_CHECKSUM:SCHEMA1.ORDERS=111\nMAT_CHECKSUM_ERROR:SCHEMA1.CUSTOMERS=EXPR_TOO_LONG\n';
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(bothSidesError))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(bothSidesError))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    const customers = output.checksumResults.find(
      (c) => c.tableName === 'SCHEMA1.CUSTOMERS',
    );
    expect(customers).toBeDefined();
    expect(customers?.match).toBe(false);
    expect(customers?.sourceChecksum).toBeNull();
    expect(customers?.targetChecksum).toBeNull();
    expect(customers?.sourceError).toBe('EXPR_TOO_LONG');
    expect(customers?.targetError).toBe('EXPR_TOO_LONG');
    expect(output.overallPassed).toBe(false);
    // The table that did compute a checksum is still compared normally.
    expect(
      output.checksumResults.find((c) => c.tableName === 'SCHEMA1.ORDERS')
        ?.match,
    ).toBe(true);
  });

  it('reports PK integrity failures in overallPassed', async () => {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout('MAT_PK:SCHEMA1.ORDERS=2,1,1\n')) // duplicates found
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.overallPassed).toBe(false);
    expect(output.pkIntegrityResults[0].duplicatePkCount).toBe(2);
  });
});

describe('runDataValidation identity columns', () => {
  const PATH_B = 'oracle-data-pump-and-aws-dms';

  /** Every comparison matches; the identity columns are what each test is about. */
  function scriptMatchingReads(): void {
    mockRunSqlInline
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES))
      .mockResolvedValueOnce(stdout(TARGET_PK))
      .mockResolvedValueOnce(stdout(TARGET_ROW_COUNTS))
      .mockResolvedValueOnce(stdout(TARGET_CHECKSUMS))
      .mockResolvedValueOnce(stdout(TARGET_SEQUENCES));
  }

  const ALWAYS_ID = {
    owner: 'SCHEMA1',
    tableName: 'ORDERS',
    columnName: 'ID',
    generationType: 'ALWAYS' as const,
    defaultOnNull: false,
  };
  const ON_NULL_ID = {
    owner: 'SCHEMA1',
    tableName: 'CUSTOMERS',
    columnName: 'ID',
    generationType: 'BY DEFAULT' as const,
    defaultOnNull: true,
  };

  it('DataPump + DMS: sets each column back to its recorded kind and restarts it past its maximum', async () => {
    useRecord(makeRecord({ recMigrationStrategy: PATH_B }));
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID, ON_NULL_ID]);
    // As CDC left them: both BY DEFAULT ON NULL, START WITH behind the ids CDC inserted.
    mockReadIdentityColumnStates
      .mockResolvedValueOnce([
        {
          ...ALWAYS_ID,
          generationType: 'BY DEFAULT',
          defaultOnNull: true,
          startWith: 96,
          maxValue: 150,
        },
        { ...ON_NULL_ID, startWith: 101, maxValue: 150 },
      ])
      .mockResolvedValueOnce([
        { ...ALWAYS_ID, startWith: 151, maxValue: 150 },
        { ...ON_NULL_ID, startWith: 151, maxValue: 150 },
      ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(mockRestoreIdentityColumns).toHaveBeenCalledWith(
      expect.any(String),
      [ALWAYS_ID, ON_NULL_ID],
    );
    expect(output.identityAdjustments).toEqual([
      {
        tableName: 'SCHEMA1.ORDERS',
        columnName: 'ID',
        recordedGenerationType: 'ALWAYS',
        recordedDefaultOnNull: false,
        generationType: 'ALWAYS',
        defaultOnNull: false,
        startWithBefore: 96,
        startWithAfter: 151,
        maxValue: 150,
        restored: true,
        definitionMatches: true,
        nextValueClear: true,
        missingOnTarget: false,
      },
      {
        tableName: 'SCHEMA1.CUSTOMERS',
        columnName: 'ID',
        recordedGenerationType: 'BY DEFAULT',
        recordedDefaultOnNull: true,
        generationType: 'BY DEFAULT',
        defaultOnNull: true,
        startWithBefore: 101,
        startWithAfter: 151,
        maxValue: 150,
        restored: true,
        definitionMatches: true,
        nextValueClear: true,
        missingOnTarget: false,
      },
    ]);
    expect(output.identityRecordFound).toBe(true);
    expect(output.overallPassed).toBe(true);
  });

  it('DataPump + DMS: without a record, leaves the columns alone and does not pass', async () => {
    useRecord(makeRecord({ recMigrationStrategy: PATH_B }));
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue(null);
    mockReadIdentityColumnStates.mockResolvedValue([
      {
        ...ALWAYS_ID,
        generationType: 'BY DEFAULT',
        defaultOnNull: true,
        startWith: 96,
        maxValue: 150,
      },
    ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    // Reading the kind off the Target now would "restore" BY DEFAULT ON NULL.
    expect(mockRestoreIdentityColumns).not.toHaveBeenCalled();
    expect(output.identityRecordFound).toBe(false);
    expect(output.identityAdjustments[0]).toMatchObject({
      restored: false,
      definitionMatches: null,
      nextValueClear: false,
    });
    expect(output.overallPassed).toBe(false);
  });

  it('fails when a column is not back to its recorded kind', async () => {
    useRecord(makeRecord({ recMigrationStrategy: PATH_B }));
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    mockReadIdentityColumnStates
      .mockResolvedValueOnce([{ ...ALWAYS_ID, startWith: 96, maxValue: 150 }])
      .mockResolvedValueOnce([
        {
          ...ALWAYS_ID,
          generationType: 'BY DEFAULT',
          defaultOnNull: true,
          startWith: 151,
          maxValue: 150,
        },
      ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.identityAdjustments[0].definitionMatches).toBe(false);
    expect(output.overallPassed).toBe(false);
  });

  it('reports a recorded column that is no longer an identity column on the Target', async () => {
    useRecord(makeRecord({ recMigrationStrategy: PATH_B }));
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID, ON_NULL_ID]);
    mockReadIdentityColumnStates.mockResolvedValue([
      { ...ON_NULL_ID, startWith: 151, maxValue: 150 },
    ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    // Only the column still there is restored: the other would fail the script.
    expect(mockRestoreIdentityColumns).toHaveBeenCalledWith(
      expect.any(String),
      [ON_NULL_ID],
    );
    expect(
      output.identityAdjustments.find((a) => a.tableName === 'SCHEMA1.ORDERS'),
    ).toMatchObject({ missingOnTarget: true, restored: false });
    expect(output.overallPassed).toBe(false);
  });

  it('DataPump only: changes nothing, and checks the kind and the next id', async () => {
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    // The Import starts each column one past its maximum.
    mockReadIdentityColumnStates.mockResolvedValue([
      { ...ALWAYS_ID, startWith: 96, maxValue: 95 },
    ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(mockRestoreIdentityColumns).not.toHaveBeenCalled();
    expect(mockReadIdentityColumnStates).toHaveBeenCalledTimes(1);
    expect(output.identityAdjustments[0]).toMatchObject({
      restored: false,
      definitionMatches: true,
      nextValueClear: true,
    });
    expect(output.overallPassed).toBe(true);
  });

  it('DataPump only: without a record, skips the kind check and still passes', async () => {
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue(null);
    mockReadIdentityColumnStates.mockResolvedValue([
      { ...ALWAYS_ID, startWith: 96, maxValue: 95 },
    ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.identityRecordFound).toBe(true);
    expect(output.identityAdjustments[0].definitionMatches).toBeNull();
    expect(output.overallPassed).toBe(true);
  });

  it('fails when a column would issue an id that already exists', async () => {
    scriptMatchingReads();
    mockLoadIdentityColumns.mockResolvedValue([ALWAYS_ID]);
    mockReadIdentityColumnStates.mockResolvedValue([
      { ...ALWAYS_ID, startWith: 96, maxValue: 150 },
    ]);

    const output = await runDataValidation(MIGRATION_ID, record);

    expect(output.identityAdjustments[0].nextValueClear).toBe(false);
    expect(output.overallPassed).toBe(false);
  });
});
