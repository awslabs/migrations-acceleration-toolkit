/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  loadExecutionSettings,
  saveExecutionSettings,
} from './inventory-io.js';
import {
  configureExecutionSettings,
  getConfigureExecutionSettingsState,
  getConfigureExecutionSettingsDatabases,
  getConfigureExecutionSettingsWaveModes,
  updateConfigureExecutionSettings,
  submitConfigureExecutionSettings,
} from './configure-execution-settings.js';
import {
  MigrationExecutionSettingsSchema,
  TARGET_VPC_CIDR_RULE,
} from '../schema/execution-settings.js';
import {
  ensureWaveRoster,
  readWaveRoster,
  updateRosterStep,
  updateWaveRoster,
  withoutMovedOut,
} from '../execution-runtime/wave-roster-store.js';
import { ORACLE_EXECUTION_ROUTE } from '../execution-runtime/oracle-execution-route.js';
import { SQLSERVER_EXECUTION_ROUTE } from '../execution-runtime/sqlserver-execution-route.js';
import {
  ORACLE_DATA_PUMP_AND_DMS,
  SQLSERVER_NATIVE_BACKUP_RESTORE,
} from '../assessment-workflows/types.js';
import { NATIVE_BACKUP_NEEDS_RDS } from './sqlserver-execution-settings-rules.js';
import {
  assessedRecord,
  saveDatabaseSettings,
  writeInventoryRevision,
} from './inventory-io.test-support.js';
import {
  TASK_CALLBACK,
  startTask,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';

// Start over asks DMS whether the last run's task still runs; AWS is not
// reachable here, so that one read is replaced.
const { readLiveDmsTask } = vi.hoisted(() => ({
  readLiveDmsTask: vi.fn(async () => undefined as unknown),
}));
vi.mock('../execution-runtime/dms-cdc.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readLiveDmsTask,
}));

const caller = taskCaller({
  init: configureExecutionSettings,
  getState: getConfigureExecutionSettingsState,
  getDatabases: getConfigureExecutionSettingsDatabases,
  getWaveModes: getConfigureExecutionSettingsWaveModes,
  update: updateConfigureExecutionSettings,
  submit: submitConfigureExecutionSettings,
});

/** One database's row as the page saves it. */
function settingsFor(
  dbIdentifier: string,
  executionMode: 'hybrid' | 'dba' = 'hybrid',
) {
  return { dbIdentifier, executionMode, targetAwsAccountId: '111111111111' };
}

function oracleDms(
  dbIdentifier: string,
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return assessedRecord(dbIdentifier, {
    recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
    dmsUnsupportedTypeTableCount: 0,
    ...overrides,
  });
}

function sqlServer(
  dbIdentifier: string,
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return assessedRecord(dbIdentifier, {
    sourceEngine: 'sqlserver',
    recMigrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
    migrationDatabases: ['Sales'],
    ...overrides,
  });
}

/** The message a refused call gave. */
function refusal(call: Promise<unknown>): Promise<string> {
  return call.then(
    () => {
      throw new Error('The call was not refused.');
    },
    (error: Error) => error.message,
  );
}

describe('configureExecutionSettings task', () => {
  const env = useTaskTestEnv();
  const lastCallbackOutput = () => env.callbacks().at(-1)?.output;

  it("keeps the wave's roster, so a re-run picks up each database where it stopped (06 D-3)", async () => {
    const migrationId = randomUUID();
    const waveId = randomUUID();
    await ensureWaveRoster(
      migrationId,
      waveId,
      [assessedRecord('db-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateRosterStep(migrationId, waveId, 'db-a', 'a1-data-pump-export', {
      status: 'succeeded',
      attempts: 1,
    });

    await startTask(caller, migrationId, { waveId, entityIds: ['db-a'] });

    const roster = await readWaveRoster(migrationId, waveId);
    expect(roster?.entities['db-a'].steps['a1-data-pump-export'].status).toBe(
      'succeeded',
    );
  });

  it('lists only assessed, included databases with default settings', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [
      oracleDms('db-a', { sourceEngine: 'oracle', tablesWithoutPk: 0 }),
      assessedRecord('db-excluded', { included: false }),
      assessedRecord('db-failed', { assessmentStatus: 'failure' }),
    ]);
    const token = await startTask(caller, migrationId);

    const { rows } = await caller.getDatabases({ token });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dbIdentifier: 'db-a',
      recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
      executionMode: 'hybrid',
      cdcReadiness: { lagSecondsMax: 5, lagSustainedMinutes: 10 },
      canBackUpToS3: false,
    });
    expect(rows[0].targetAwsAccountId).toBeUndefined();
    expect(rows[0].nativeBackup).toBeUndefined();
  });

  it('starts from the migration-wide values saved before per-database settings', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [oracleDms('db-a')]);
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        targetAwsAccountId: '111111111111',
        cdcReadiness: { lagSecondsMax: 30 },
      }),
    );
    const token = await startTask(caller, migrationId);

    const { rows } = await caller.getDatabases({ token });
    expect(rows[0]).toMatchObject({
      executionMode: 'hybrid',
      targetAwsAccountId: '111111111111',
      cdcReadiness: { lagSecondsMax: 30, lagSustainedMinutes: 10 },
    });
  });

  it('saves each database separately and the runtime reads its own entry', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [
      oracleDms('db-a'),
      oracleDms('db-b'),
    ]);
    const token = await startTask(caller, migrationId);

    await caller.update({
      token,
      databases: [
        {
          dbIdentifier: 'db-a',
          executionMode: 'dba',
          cdcReadiness: { lagSecondsMax: 3, lagSustainedMinutes: 4 },
          targetAwsAccountId: '111111111111',
        },
        {
          dbIdentifier: 'db-b',
          executionMode: 'hybrid',
          cdcReadiness: { lagSecondsMax: 20, lagSustainedMinutes: 30 },
          targetAwsAccountId: '222222222222',
        },
      ],
    });

    const a = await loadExecutionSettings(migrationId, 'db-a');
    const b = await loadExecutionSettings(migrationId, 'db-b');
    expect(a).toMatchObject({
      executionMode: 'dba',
      cdcReadiness: { lagSecondsMax: 3 },
    });
    // A manual migration never uses the Target AWS account ID.
    expect(a?.targetAwsAccountId).toBeUndefined();
    expect(b).toMatchObject({
      executionMode: 'hybrid',
      cdcReadiness: { lagSecondsMax: 20 },
      targetAwsAccountId: '222222222222',
    });
    // Migration-wide values (and worker placement) are left untouched.
    const wide = await loadExecutionSettings(migrationId);
    expect(wide).toMatchObject({
      executionMode: 'hybrid',
      workerPlacement: 'option-c',
    });
    expect(wide?.targetAwsAccountId).toBeUndefined();
  });

  it('falls back to the migration-wide values for a database with no entry', async () => {
    const migrationId = randomUUID();
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        targetAwsAccountId: '333333333333',
        databases: {
          'db-a': { executionMode: 'dba', targetAwsAccountId: '111111111111' },
        },
      }),
    );
    const other = await loadExecutionSettings(migrationId, 'db-other');
    expect(other).toMatchObject({
      executionMode: 'hybrid',
      targetAwsAccountId: '333333333333',
    });
  });

  it('rejects a database that is not part of the task', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [assessedRecord('db-a')]);
    const token = await startTask(caller, migrationId);

    await expect(
      caller.update({
        token,
        databases: [settingsFor('db-unknown')],
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses to submit until every database has a saved Target AWS account ID', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [
      assessedRecord('db-a'),
      assessedRecord('db-b'),
    ]);
    const token = await startTask(caller, migrationId);

    await expect(caller.submit({ token })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    await caller.update({
      token,
      databases: [
        settingsFor('db-a'),
        {
          dbIdentifier: 'db-b',
          executionMode: 'hybrid',
        },
      ],
    });
    await expect(caller.submit({ token })).rejects.toThrow(/db-b/);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('completes the task and calls back once every database is set', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [assessedRecord('db-a')]);
    const token = await startTask(caller, migrationId);
    await caller.update({
      token,
      databases: [settingsFor('db-a')],
    });

    await expect(caller.submit({ token })).resolves.toEqual({
      status: 'completed',
      databaseCount: 1,
      manual: false,
    });
    expect(env.fetch).toHaveBeenCalledWith(
      TASK_CALLBACK,
      expect.objectContaining({
        body: JSON.stringify({
          token,
          status: 'success',
          output: {
            databaseCount: 1,
            manual: false,
            excludedEntities: {},
            nativeBackupEntityIds: [],
            automatedEntityIds: [],
            manualBackupEntityIds: [],
            otherStrategyEntityIds: [],
          },
        }),
      }),
    );
    const state = await caller.getState({ token });
    expect(state.status).toBe('completed');

    // A completed task is read-only.
    await expect(caller.update({ token, databases: [] })).rejects.toMatchObject(
      { code: 'BAD_REQUEST' },
    );
  });

  it('keeps the migration-wide worker placement when per-database entries are saved', async () => {
    const migrationId = randomUUID();
    await writeInventoryRevision(migrationId, [assessedRecord('db-a')]);
    // A migration saved before the default became Option C.
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({
        migrationId,
        workerPlacement: 'option-b',
      }),
    );
    const token = await startTask(caller, migrationId);
    await caller.update({
      token,
      databases: [settingsFor('db-a')],
    });

    const a = await loadExecutionSettings(migrationId, 'db-a');
    expect(a).toMatchObject({
      executionMode: 'hybrid',
      targetAwsAccountId: '111111111111',
      workerPlacement: 'option-b',
    });
  });

  describe('Hybrid data migration = No', () => {
    const keyless = (dbIdentifier: string) =>
      assessedRecord(dbIdentifier, {
        recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
        minimalCutoverDowntimeRequired: true,
        tablesWithoutPk: 2,
      });

    it('locks Hybrid to No for a minimal-downtime database with tables without a PK', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [keyless('db-a')]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0]).toMatchObject({
        tablesWithoutPk: 2,
        hybridLocked: true,
        executionMode: 'dba',
      });
    });

    it('does not lock a DataPump Only database with tables without a PK', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', {
          recMigrationStrategy: 'oracle-data-pump',
          minimalCutoverDowntimeRequired: false,
          tablesWithoutPk: 2,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0].hybridLocked).toBe(false);
    });

    // Minimal downtime off, so the assessment chose DataPump Only, and the
    // strategy was then overridden to DataPump + DMS in Review recommended migration.
    it('locks a database overridden to DataPump + DMS with tables without a PK', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        oracleDms('db-a', {
          minimalCutoverDowntimeRequired: false,
          tablesWithoutPk: 2,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0]).toMatchObject({
        hybridLocked: true,
        executionMode: 'dba',
      });
    });

    it('does not lock a DataPump + DMS database whose tables all have a PK', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        oracleDms('db-a', {
          minimalCutoverDowntimeRequired: true,
          tablesWithoutPk: 0,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0].hybridLocked).toBe(false);
    });

    // DMS writes NULL to a BFILE, ROWID, UROWID, ANYDATA, REF or user-defined
    // type column for every row it applies during CDC.
    it('locks a Path B database with tables of a type DMS does not replicate', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', {
          recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
          tablesWithoutPk: 0,
          dmsUnsupportedTypeTableCount: 3,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0]).toMatchObject({
        dmsUnsupportedTypeTableCount: 3,
        hybridLocked: true,
        executionMode: 'dba',
      });
    });

    // An inventory from before the Collector counted them: unknown must not
    // read as "none".
    it('locks a Path B database whose DMS-unsupported types were not collected', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', {
          recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
          tablesWithoutPk: 0,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0]).toMatchObject({
        dmsUnsupportedTypeTableCount: null,
        hybridLocked: true,
        executionMode: 'dba',
      });
    });

    it('does not lock a DataPump Only database whose DMS-unsupported types were not collected', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', {
          recMigrationStrategy: 'oracle-data-pump',
          tablesWithoutPk: 0,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0].hybridLocked).toBe(false);
    });

    // Every cause lies in a schema left out of the migration, which DMS CDC
    // never replicates (Donghua's ORCLEE, 2026-11-17).
    it('does not lock a Path B database whose tables without a PK or with a DMS-unsupported type are all outside the migration schemas', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        oracleDms('db-a', {
          migrationSchemas: ['CO', 'HR'],
          tablesWithoutPk: 2,
          tablesWithoutPkTables: ['SH.COSTS', 'SH.SALES'],
          dmsUnsupportedTypeTableCount: 2,
          dmsUnsupportedTypeTables: [
            'SH.DR$SUP_TEXT_IDX$K',
            'SH.DR$SUP_TEXT_IDX$U',
          ],
        }),
        oracleDms('db-b', {
          migrationSchemas: ['CO', 'HR', 'SH'],
          tablesWithoutPk: 2,
          tablesWithoutPkTables: ['SH.COSTS', 'SH.SALES'],
        }),
        oracleDms('db-c', {
          migrationSchemas: ['CO', 'HR'],
          tablesWithoutPk: 2,
        }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      const byId = new Map(rows.map((row) => [row.dbIdentifier, row]));
      expect(byId.get('db-a')).toMatchObject({
        tablesWithoutPk: 0,
        dmsUnsupportedTypeTableCount: 0,
        hybridLocked: false,
      });
      // SH is migrated too, so DMS replicates its tables.
      expect(byId.get('db-b')).toMatchObject({
        tablesWithoutPk: 2,
        hybridLocked: true,
      });
      // No list: the count cannot be narrowed.
      expect(byId.get('db-c')).toMatchObject({
        tablesWithoutPk: 2,
        hybridLocked: true,
      });
    });

    it('refuses to save Hybrid = Yes for a locked database', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [keyless('db-a')]);
      const token = await startTask(caller, migrationId);

      await expect(
        caller.update({ token, databases: [settingsFor('db-a', 'hybrid')] }),
      ).rejects.toThrow(/db-a/);
    });

    it('drops the Target AWS account ID and submits a manual wave without one', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        keyless('db-a'),
        assessedRecord('db-b'),
      ]);
      const token = await startTask(caller, migrationId);
      await caller.update({
        token,
        databases: [settingsFor('db-a', 'dba'), settingsFor('db-b', 'dba')],
      });

      const saved = await loadExecutionSettings(migrationId, 'db-b');
      expect(saved?.targetAwsAccountId).toBeUndefined();
      await expect(caller.submit({ token })).resolves.toEqual({
        status: 'completed',
        databaseCount: 2,
        manual: true,
      });
      expect(env.fetch).toHaveBeenCalledWith(
        TASK_CALLBACK,
        expect.objectContaining({
          body: JSON.stringify({
            token,
            status: 'success',
            output: {
              databaseCount: 2,
              manual: true,
              excludedEntities: {},
              nativeBackupEntityIds: [],
              automatedEntityIds: [],
              manualBackupEntityIds: [],
              otherStrategyEntityIds: [],
            },
          }),
        }),
      );
    });

    it('refuses to submit a locked database saved as Hybrid', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [keyless('db-a')]);
      // Saved past the update procedure, e.g. by an earlier engine version.
      await saveDatabaseSettings(migrationId, {
        'db-a': settingsFor('db-a', 'hybrid'),
      });
      const token = await startTask(caller, migrationId);

      await expect(caller.submit({ token })).rejects.toThrow(/db-a/);
      expect(env.fetch).not.toHaveBeenCalled();
    });

    it('refuses to submit an Oracle wave that mixes Hybrid Yes and No', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', { sourceEngine: 'oracle' }),
        assessedRecord('db-b', { sourceEngine: 'oracle' }),
      ]);
      const token = await startTask(caller, migrationId);
      await caller.update({
        token,
        databases: [settingsFor('db-a', 'hybrid'), settingsFor('db-b', 'dba')],
      });

      await expect(caller.submit({ token })).rejects.toThrow(/cannot mix/);
      expect(env.fetch).not.toHaveBeenCalled();
    });
  });

  describe('in a wave', () => {
    it("lists only the wave's databases, each from its newest revision", async () => {
      const migrationId = randomUUID();
      const waveId = randomUUID();
      await writeInventoryRevision(
        migrationId,
        [assessedRecord('db-a'), assessedRecord('db-b')],
        '2026-10-05T00:00:00.000Z',
      );
      await writeInventoryRevision(
        migrationId,
        [oracleDms('db-a'), assessedRecord('db-c')],
        '2026-10-06T00:00:00.000Z',
      );
      const token = await startTask(caller, migrationId, {
        waveId,
        entityIds: ['db-a', 'db-b'],
      });

      const { rows } = await caller.getDatabases({ token });
      expect(rows.map((r) => r.dbIdentifier)).toEqual(['db-a', 'db-b']);
      expect(rows[0].recMigrationStrategy).toBe(ORACLE_DATA_PUMP_AND_DMS);
      expect(await caller.getState({ token })).toMatchObject({
        waveId,
        entityIds: ['db-a', 'db-b'],
      });

      // A database of another wave cannot be saved through this task.
      await expect(
        caller.update({
          token,
          databases: [
            {
              dbIdentifier: 'db-c',
              executionMode: 'hybrid',
            },
          ],
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('requires a source backup folder for a native backup and restore server, and refuses one that is not a plain path', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        sqlServer('mss-0'),
        sqlServer('mss-1'),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-0', 'mss-1'],
      });
      const save = (sourceBackupFolder?: string) =>
        caller.update({
          token,
          databases: [
            { ...settingsFor('mss-1'), nativeBackup: { sourceBackupFolder } },
          ],
        });
      await caller.update({
        token,
        databases: [
          {
            ...settingsFor('mss-0'),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
        ],
      });

      await save();
      expect(await refusal(caller.submit({ token }))).toMatch(
        /backup folder.*: mss-1\.$/,
      );

      for (const folder of [
        'D:\\Backups" & del /q C:\\* & "',
        '/var/opt/mssql/back\\up',
        'backups',
      ]) {
        await expect(save(folder)).rejects.toMatchObject({
          code: 'BAD_REQUEST',
        });
      }

      await save('D:\\Backups');
      await caller.submit({ token });
      expect(
        (await loadExecutionSettings(migrationId, 'mss-1'))?.nativeBackup
          ?.sourceBackupFolder,
      ).toBe('D:\\Backups');
    });

    it('refuses a native backup and restore server whose inventory row has no Migration Databases, before asking for its account, but not one migrated another way', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        sqlServer('mss-listed'),
        sqlServer('mss-native', { migrationDatabases: undefined }),
        sqlServer('mss-dms', {
          recMigrationStrategy: 'native-backup-restore-dms',
          migrationDatabases: undefined,
        }),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-listed', 'mss-native', 'mss-dms'],
      });
      await caller.update({
        token,
        databases: [
          {
            ...settingsFor('mss-listed'),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
          {
            dbIdentifier: 'mss-native',
            executionMode: 'hybrid',
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
          { dbIdentifier: 'mss-dms', executionMode: 'dba' },
        ],
      });

      expect(await refusal(caller.submit({ token }))).toMatch(
        /Migration Databases.*: mss-native\.$/,
      );
    });

    it('refuses native backup and restore onto RDS Custom, but not another strategy there', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        sqlServer('mss-native', { recTargetPlatform: 'rds-custom' }),
        sqlServer('mss-mirroring', {
          recTargetPlatform: 'rds-custom',
          recMigrationStrategy: 'db-mirroring',
        }),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-native', 'mss-mirroring'],
      });
      await caller.update({
        token,
        databases: [
          {
            ...settingsFor('mss-native'),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
          settingsFor('mss-mirroring', 'dba'),
        ],
      });

      expect(await refusal(caller.submit({ token }))).toBe(
        `${NATIVE_BACKUP_NEEDS_RDS}. Native backup and restore onto RDS Custom is recommended for: mss-native.`,
      );
    });

    it('backs a SQL Server 2022 server up straight to S3 without a backup folder, but not an older one or Express', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        sqlServer('mss-2022', { sqlServerCurrentVersion: '16.0.4135.4' }),
        sqlServer('mss-2019', { sqlServerCurrentVersion: '15.0.4382.1' }),
        sqlServer('mss-express', {
          sqlServerCurrentVersion: '16.0.4135.4',
          sqlServerEditionShort: 'Express',
        }),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-2022', 'mss-2019', 'mss-express'],
      });
      const save = (backupTo2019: 'source-disk' | 's3') =>
        caller.update({
          token,
          databases: [
            { ...settingsFor('mss-2022'), nativeBackup: { backupTo: 's3' } },
            {
              ...settingsFor('mss-2019'),
              nativeBackup: {
                backupTo: backupTo2019,
                sourceBackupFolder: 'D:\\Backups',
              },
            },
            {
              ...settingsFor('mss-express'),
              nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
            },
          ],
        });

      expect(
        (await caller.getDatabases({ token })).rows.map(
          ({ canBackUpToS3 }) => canBackUpToS3,
        ),
      ).toEqual([true, false, false]);
      expect(await refusal(save('s3'))).toMatch(/S3.*mss-2019/);
      await save('source-disk');
      await caller.submit({ token });
      expect(
        (await loadExecutionSettings(migrationId, 'mss-2022'))?.nativeBackup,
      ).toMatchObject({ backupTo: 's3' });
    });

    it('splits a SQL Server wave into the servers MAT migrates, those you back up and restore, and those you migrate another way', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        sqlServer('mss-auto'),
        sqlServer('mss-dba'),
        sqlServer('mss-dms', {
          recMigrationStrategy: 'native-backup-restore-dms',
        }),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-auto', 'mss-dba', 'mss-dms'],
      });
      const yourBackups = {
        dbIdentifier: 'mss-dba',
        executionMode: 'dba' as const,
        nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
      };
      // MAT does not migrate it, so Hybrid is No and it needs no account.
      const { rows } = await caller.getDatabases({ token });
      expect(rows.find((row) => row.dbIdentifier === 'mss-dms')).toMatchObject({
        hybridLocked: true,
        executionMode: 'dba',
      });
      expect(
        await refusal(
          caller.update({
            token,
            databases: [{ dbIdentifier: 'mss-dms', executionMode: 'hybrid' }],
          }),
        ),
      ).toContain('mss-dms');
      await caller.update({
        token,
        databases: [
          {
            ...settingsFor('mss-auto'),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
          yourBackups,
          { dbIdentifier: 'mss-dms', executionMode: 'dba' },
        ],
      });
      // Its commands name the bucket and roles in the account.
      expect(await refusal(caller.submit({ token }))).toMatch(
        /account.*mss-dba/,
      );
      await caller.update({
        token,
        databases: [{ ...yourBackups, targetAwsAccountId: '222222222222' }],
      });

      await caller.submit({ token });

      expect(
        (await loadExecutionSettings(migrationId, 'mss-dba'))
          ?.targetAwsAccountId,
      ).toBe('222222222222');
      expect(lastCallbackOutput()).toMatchObject({
        nativeBackupEntityIds: ['mss-auto', 'mss-dba'],
        automatedEntityIds: ['mss-auto'],
        manualBackupEntityIds: ['mss-dba'],
        otherStrategyEntityIds: ['mss-dms'],
      });
    });

    it("refuses settings the database's migration strategy does not use", async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [sqlServer('mss-1')]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['mss-1'],
      });

      expect(
        await refusal(
          caller.update({
            token,
            databases: [
              { ...settingsFor('mss-1'), cdcReadiness: { lagSecondsMax: 5 } },
            ],
          }),
        ),
      ).toMatch(/mss-1 \(CDC readiness/);
    });
  });

  describe('target VPC range', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const manual = (dbIdentifier: string, targetVpcCidr?: string) => ({
      ...settingsFor(dbIdentifier, 'dba'),
      ...(targetVpcCidr ? { targetVpcCidr } : {}),
    });
    const expectConflict = (failure: string, ...parts: string[]) => {
      for (const part of parts) expect(failure).toContain(part);
    };

    it("starts from the Oracle record's range, which a range saved here replaces", async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', { targetVpcCidr: '10.9.0.0/16' }),
        assessedRecord('db-b', { targetVpcCidr: '10.8.0.0/16' }),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.update({
        token,
        databases: [manual('db-b', '10.11.0.0/16')],
      });

      expect(rows.map((row) => row.targetVpcCidr)).toEqual([
        '10.9.0.0/16',
        '10.11.0.0/16',
      ]);
    });

    it("suggests a range for each database clear of MAT's VPC and the ranges already chosen", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '10.1.0.0/16');
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a'),
        assessedRecord('db-b'),
        assessedRecord('db-c'),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.update({
        token,
        databases: [manual('db-c', '10.2.0.0/16')],
      });

      expect(rows.map((row) => row.targetVpcCidr)).toEqual([
        '10.3.0.0/16',
        '10.4.0.0/16',
        '10.2.0.0/16',
      ]);
      for (const notFirstOrNotPrivate of ['10.1.0.1/16', '8.8.0.0/16']) {
        await expect(
          caller.update({
            token,
            databases: [manual('db-a', notFirstOrNotPrivate)],
          }),
        ).rejects.toThrow(TARGET_VPC_CIDR_RULE);
      }
    });

    it("suggests and checks ranges clear of other migrations' targets, which MAT's VPC is peered with too", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '');
      const other = randomUUID();
      await saveDatabaseSettings(other, {
        'db-x': { executionMode: 'dba', targetVpcCidr: '10.1.0.0/16' },
      });
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a'),
        assessedRecord('db-b'),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows.map((row) => row.targetVpcCidr)).toEqual([
        '10.2.0.0/16',
        '10.3.0.0/16',
      ]);

      await caller.update({
        token,
        databases: [manual('db-a', '10.1.128.0/17'), manual('db-b')],
      });
      expectConflict(
        await refusal(caller.submit({ token })),
        "db-a's",
        '10.1.128.0/17',
        "db-x's (10.1.0.0/16)",
        other,
      );
    });

    // A new range would replace the deployed VPC, which its RDS subnet group
    // cannot move to.
    it("keeps the range another migration gave a database last over its record's, as its deployed VPC has it", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '');
      vi.useFakeTimers({ toFake: ['Date'] });
      const saveIn = async (
        savedAt: string,
        ranges: Record<string, string>,
      ) => {
        vi.setSystemTime(new Date(savedAt));
        await saveDatabaseSettings(
          randomUUID(),
          Object.fromEntries(
            Object.entries(ranges).map(([dbIdentifier, targetVpcCidr]) => [
              dbIdentifier,
              { executionMode: 'dba', targetVpcCidr },
            ]),
          ),
        );
      };
      await saveIn('2026-01-02T00:00:00Z', { 'db-a': '10.6.0.0/16' });
      await saveIn('2026-01-01T00:00:00Z', {
        'db-a': '10.5.0.0/16',
        'db-x': '10.1.0.0/16',
      });
      vi.useRealTimers();
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a', { targetVpcCidr: '10.9.0.0/16' }),
        assessedRecord('db-b'),
      ]);
      const token = await startTask(caller, migrationId);

      const { rows } = await caller.getDatabases({ token });
      expect(rows.map((row) => row.targetVpcCidr)).toEqual([
        '10.6.0.0/16',
        '10.2.0.0/16',
      ]);

      await caller.update({
        token,
        databases: [manual('db-a'), manual('db-b')],
      });
      await caller.submit({ token });
      // Generate IaC builds each VPC from the saved range.
      for (const [dbIdentifier, range] of [
        ['db-a', '10.6.0.0/16'],
        ['db-b', '10.2.0.0/16'],
      ]) {
        expect(
          (await loadExecutionSettings(migrationId, dbIdentifier))
            ?.targetVpcCidr,
        ).toBe(range);
      }
    });

    // Another account's stack of the same name is a VPC of its own, which MAT
    // is peered with too.
    it('neither reuses nor overlaps the range of a same-named target in another account', async () => {
      vi.stubEnv('MAT_VPC_CIDR', '');
      const other = randomUUID();
      await saveDatabaseSettings(other, {
        ORCL: { ...settingsFor('ORCL'), targetVpcCidr: '10.6.0.0/16' },
      });
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [oracleDms('ORCL')]);
      const token = await startTask(caller, migrationId);
      const inAnotherAccount = (targetVpcCidr?: string) => ({
        ...settingsFor('ORCL'),
        targetAwsAccountId: '222222222222',
        ...(targetVpcCidr ? { targetVpcCidr } : {}),
      });

      const { rows } = await caller.update({
        token,
        databases: [inAnotherAccount()],
      });
      expect(rows[0].targetVpcCidr).toBe('10.1.0.0/16');

      await caller.update({
        token,
        databases: [inAnotherAccount('10.6.0.0/16')],
      });
      expectConflict(
        await refusal(caller.submit({ token })),
        "ORCL's target VPC range 10.6.0.0/16",
        "ORCL's (10.6.0.0/16)",
        other,
      );
    });

    it("refuses to submit ranges that overlap MAT's VPC or each other, since they could not be peered", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '10.0.0.0/16');
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a'),
        assessedRecord('db-b'),
        assessedRecord('db-c'),
      ]);
      const token = await startTask(caller, migrationId);
      await caller.update({
        token,
        databases: [
          manual('db-a', '10.0.128.0/17'),
          manual('db-b', '10.5.0.0/16'),
          manual('db-c', '10.5.16.0/20'),
        ],
      });

      const conflicts = (await refusal(caller.submit({ token }))).split('; ');

      expect(conflicts).toHaveLength(2);
      expectConflict(conflicts[0], "db-a's", '10.0.128.0/17', '(10.0.0.0/16)');
      expectConflict(
        conflicts[1],
        "db-b's",
        '10.5.0.0/16',
        "db-c's (10.5.16.0/20)",
      );
      expect(env.fetch).not.toHaveBeenCalled();
    });

    it("gives each server's laptop VPN a range of its own, and keeps it", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '');
      const other = randomUUID();
      const saveOtherServer = (clientVpnCidr?: string) =>
        saveDatabaseSettings(other, {
          'mss-x': {
            ...manual('mss-x', '10.50.0.0/16'),
            ...(clientVpnCidr ? { clientVpnCidr } : {}),
          },
        });
      await saveOtherServer('172.16.0.0/22');
      const migrationId = randomUUID();
      const servers = { 'mss-a': '10.101.0.0/16', 'mss-b': '10.165.0.0/16' };
      await writeInventoryRevision(
        migrationId,
        Object.keys(servers).map((id) => sqlServer(id)),
      );
      const saveAndSubmit = async () => {
        const token = await startTask(caller, migrationId);
        await caller.update({
          token,
          databases: Object.entries(servers).map(([id, targetVpcCidr]) => ({
            ...manual(id, targetVpcCidr),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          })),
        });
        await caller.submit({ token });
        return Promise.all(
          Object.keys(servers).map(
            async (id) =>
              (await loadExecutionSettings(migrationId, id))?.clientVpnCidr,
          ),
        );
      };

      const first = await saveAndSubmit();
      await saveOtherServer();

      expect(first).toEqual(['172.16.4.0/22', '172.16.8.0/22']);
      expect(await saveAndSubmit()).toEqual(first);
    });

    it("gives each Oracle database's laptop VPN a range of its own", async () => {
      vi.stubEnv('MAT_VPC_CIDR', '');
      const migrationId = randomUUID();
      const databases = { 'db-a': '10.101.0.0/16', 'db-b': '10.165.0.0/16' };
      await writeInventoryRevision(
        migrationId,
        Object.keys(databases).map((id) => oracleDms(id)),
      );
      const token = await startTask(caller, migrationId);
      await caller.update({
        token,
        databases: Object.entries(databases).map(([id, targetVpcCidr]) =>
          manual(id, targetVpcCidr),
        ),
      });

      await caller.submit({ token });

      expect(
        await Promise.all(
          Object.keys(databases).map(
            async (id) =>
              (await loadExecutionSettings(migrationId, id))?.clientVpnCidr,
          ),
        ),
      ).toEqual(['172.16.0.0/22', '172.16.4.0/22']);
    });
  });
  describe('on a re-run of the wave (06 D-3 (1))', () => {
    /** A wave that ran before: db-a exported, db-b failed its Export, db-c
     * was excluded at UA1. */
    async function rerunWave() {
      const migrationId = randomUUID();
      const waveId = randomUUID();
      const ids = ['db-a', 'db-b', 'db-c'];
      await writeInventoryRevision(
        migrationId,
        ids.map((id) => assessedRecord(id)),
      );
      const token = await startTask(caller, migrationId, {
        waveId,
        entityIds: ids,
      });
      await caller.update({
        token,
        databases: ids.map((id) => settingsFor(id)),
      });
      await ensureWaveRoster(
        migrationId,
        waveId,
        ids.map((id) => assessedRecord(id)),
        ORACLE_EXECUTION_ROUTE.pathOf,
      );
      await updateRosterStep(
        migrationId,
        waveId,
        'db-a',
        'a1-data-pump-export',
        {
          status: 'succeeded',
          attempts: 1,
          completedAt: '2026-10-14T10:00:00.000Z',
        },
      );
      await updateRosterStep(
        migrationId,
        waveId,
        'db-b',
        'a1-data-pump-export',
        {
          status: 'failed',
          attempts: 1,
          completedAt: '2026-10-14T10:00:00.000Z',
          message: 'ORA-27072',
        },
      );
      await updateWaveRoster(migrationId, waveId, (current) => {
        if (!current) return null;
        current.entities['db-c'].state = 'excluded';
        current.entities['db-c'].excludedBy = 'ua1-dba-quiesce';
        current.entities['db-c'].excludedReason = 'licence';
        return current;
      });
      const roster = async () => (await readWaveRoster(migrationId, waveId))!;
      return { token, roster };
    }

    it('shows where each database stopped, and starts an excluded one on Exclude', async () => {
      const { token } = await rerunWave();

      const { rows } = await caller.getDatabases({ token });
      const previous = Object.fromEntries(
        rows.map((r) => [r.dbIdentifier, r.previous]),
      );

      expect(previous['db-a']).toMatchObject({
        state: 'active',
        lastStep: { step: 'a1-data-pump-export', status: 'succeeded' },
        defaultChoice: 'continue',
      });
      expect(previous['db-b']?.lastStep).toMatchObject({
        status: 'failed',
        message: 'ORA-27072',
      });
      expect(previous['db-c']).toMatchObject({
        state: 'excluded',
        excludedBy: 'ua1-dba-quiesce',
        excludedReason: 'licence',
        defaultChoice: 'exclude',
      });
    });

    it('has nothing to show on a first run', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [assessedRecord('db-a')]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['db-a'],
      });

      const { rows } = await caller.getDatabases({ token });
      expect(rows[0].previous).toBeUndefined();
    });

    it('continues by default and keeps an excluded database out', async () => {
      const { token, roster } = await rerunWave();

      await expect(caller.submit({ token })).resolves.toMatchObject({
        databaseCount: 2,
      });

      const { entities } = await roster();
      expect(entities['db-a'].steps['a1-data-pump-export'].status).toBe(
        'succeeded',
      );
      expect(entities['db-c'].state).toBe('excluded');
      expect(lastCallbackOutput().excludedEntities).toEqual({
        'db-c': entities['db-c'].excludedAt ?? (await roster()).createdAt,
      });
    });

    it('asks again on Continue what a person confirmed in the last run', async () => {
      const { token, roster } = await rerunWave();
      await updateRosterStep(
        (await caller.getState({ token })).migrationId,
        (await roster()).waveId,
        'db-a',
        'ua1-dba-quiesce',
        { status: 'succeeded', attempts: 1 },
      );

      await caller.submit({ token });

      const { steps } = (await roster()).entities['db-a'];
      expect(steps).not.toHaveProperty('ua1-dba-quiesce');
      expect(steps['a1-data-pump-export'].status).toBe('succeeded');
    });

    it('forgets a restarted database, and brings back an excluded one on Continue', async () => {
      const { token, roster } = await rerunWave();

      await caller.submit({
        token,
        rerun: { 'db-a': 'restart', 'db-c': 'continue' },
      });

      const { entities } = await roster();
      expect(entities['db-a']).toBeUndefined();
      expect(entities['db-c']).toMatchObject({ state: 'active' });
      expect(entities['db-c']).not.toHaveProperty('excludedBy');
      expect(entities['db-b'].steps['a1-data-pump-export'].status).toBe(
        'failed',
      );
      // The Platform takes db-c back off its excluded list.
      expect(lastCallbackOutput().excludedEntities).toEqual({});
    });

    it('excludes a database the operator takes off the wave', async () => {
      const { token, roster } = await rerunWave();

      await expect(
        caller.submit({ token, rerun: { 'db-b': 'exclude' } }),
      ).resolves.toMatchObject({ databaseCount: 1 });

      expect((await roster()).entities['db-b']).toMatchObject({
        state: 'excluded',
        excludedBy: 'configure-execution-settings',
      });
    });

    it('refuses to exclude every database', async () => {
      const { token } = await rerunWave();

      await expect(
        caller.submit({
          token,
          rerun: { 'db-a': 'exclude', 'db-b': 'exclude' },
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('refuses to continue a database whose mode changed, and lets it start over', async () => {
      const { token, roster } = await rerunWave();
      await caller.update({ token, databases: [settingsFor('db-a', 'dba')] });

      await expect(caller.submit({ token })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('db-a'),
      });
      // Mixed modes are refused anyway; with db-b set to No as well the wave
      // is manual, and starting both over is accepted.
      await caller.update({ token, databases: [settingsFor('db-b', 'dba')] });
      await expect(
        caller.submit({
          token,
          rerun: { 'db-a': 'restart', 'db-b': 'restart' },
        }),
      ).resolves.toMatchObject({ manual: true });
      expect((await roster()).entities['db-a']).toBeUndefined();
    });

    it('refuses to continue a server whose migration path changed with its strategy, Hybrid No on both, and lets it start over', async () => {
      const migrationId = randomUUID();
      const waveId = randomUUID();
      const migratedAnotherWay = sqlServer('mss-1', {
        recMigrationStrategy: 'native-backup-restore-dms',
      });
      await writeInventoryRevision(migrationId, [migratedAnotherWay]);
      const token = await startTask(caller, migrationId, {
        waveId,
        entityIds: ['mss-1'],
      });
      await caller.update({
        token,
        databases: [{ dbIdentifier: 'mss-1', executionMode: 'dba' }],
      });
      await ensureWaveRoster(
        migrationId,
        waveId,
        [migratedAnotherWay],
        SQLSERVER_EXECUTION_ROUTE.pathOf,
      );
      await updateRosterStep(
        migrationId,
        waveId,
        'mss-1',
        'sql-server-migrate-to-cutover',
        { status: 'succeeded', attempts: 1 },
      );
      await writeInventoryRevision(
        migrationId,
        [sqlServer('mss-1')],
        '2026-10-06T00:00:00.000Z',
      );
      await caller.update({
        token,
        databases: [
          {
            ...settingsFor('mss-1', 'dba'),
            nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
          },
        ],
      });

      expect(await refusal(caller.submit({ token }))).toMatch(
        /migration path.*mss-1/,
      );
      await expect(
        caller.submit({ token, rerun: { 'mss-1': 'restart' } }),
      ).resolves.toMatchObject({ databaseCount: 1 });
    });

    it('refuses a choice for a database with no earlier run', async () => {
      const { token } = await rerunWave();
      await expect(
        caller.submit({ token, rerun: { 'db-x': 'restart' } }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('moves a database instead of applying its re-run choice', async () => {
      const { token, roster } = await rerunWave();

      await caller.submit({
        token,
        rerun: { 'db-b': 'restart' },
        moves: { 'db-b': 'wave-2' },
      });

      expect((await roster()).entities['db-b']).toMatchObject({
        state: 'excluded',
        movedOut: true,
      });
      expect(lastCallbackOutput().movedEntities).toEqual({ 'db-b': 'wave-2' });
    });

    describe('starting over a database whose last run reached CDC', () => {
      const TASK_ARN = 'arn:aws:dms:us-east-1:111111111111:task:db-a-cdc-only';

      async function rerunWaveWithCdc(ab3: 'succeeded' | 'failed') {
        const rerun = await rerunWave();
        const { migrationId, waveId } = await caller.getState({
          token: rerun.token,
        });
        await updateRosterStep(
          migrationId,
          waveId!,
          'db-a',
          'ab3-start-dms-cdc',
          {
            status: ab3,
            attempts: 1,
          },
        );
        return rerun;
      }

      beforeEach(() => {
        readLiveDmsTask.mockReset();
        readLiveDmsTask.mockResolvedValue(undefined);
      });

      it('refuses while DMS reports its task running, and changes nothing', async () => {
        readLiveDmsTask.mockResolvedValue({
          taskArn: TASK_ARN,
          status: 'running',
        });
        const { token, roster } = await rerunWaveWithCdc('succeeded');
        const callbacks = env.fetch.mock.calls.length;

        await expect(
          caller.submit({ token, rerun: { 'db-a': 'restart' } }),
        ).rejects.toMatchObject({
          code: 'BAD_REQUEST',
          message: expect.stringContaining(`db-a (running: ${TASK_ARN})`),
        });
        expect((await roster()).entities['db-a']).toBeDefined();
        expect(env.fetch.mock.calls.length).toBe(callbacks);
        expect((await caller.getState({ token })).status).toBe('pending');
      });

      // The roster records AB3 as failed even when DMS had already started
      // the task, which is why DMS is asked rather than the roster.
      it('asks DMS after a failed AB3 too, and starts over once the task is stopped', async () => {
        const { token, roster } = await rerunWaveWithCdc('failed');

        await caller.submit({ token, rerun: { 'db-a': 'restart' } });

        expect(readLiveDmsTask).toHaveBeenCalledTimes(1);
        expect(readLiveDmsTask.mock.calls[0][1]).toMatchObject({
          dbIdentifier: 'db-a',
        });
        expect((await roster()).entities['db-a']).toBeUndefined();
      });

      it('refuses when the task cannot be checked', async () => {
        readLiveDmsTask.mockRejectedValue(new Error('AccessDenied'));
        const { token } = await rerunWaveWithCdc('succeeded');

        await expect(
          caller.submit({ token, rerun: { 'db-a': 'restart' } }),
        ).rejects.toThrow(
          /Could not check whether the DMS task .* db-a .*AccessDenied/,
        );
      });

      it('does not ask DMS for a database that never reached CDC, or that continues', async () => {
        const { token } = await rerunWaveWithCdc('succeeded');

        await caller.submit({
          token,
          rerun: { 'db-a': 'continue', 'db-b': 'restart' },
        });

        expect(readLiveDmsTask).not.toHaveBeenCalled();
      });
    });

    it('refuses to move a database whose change sync still runs', async () => {
      const { token } = await rerunWave();
      await updateRosterStep(
        (await caller.getState({ token })).migrationId,
        (await caller.getState({ token })).waveId!,
        'db-a',
        'ab3-start-dms-cdc',
        { status: 'succeeded', attempts: 1 },
      );

      await expect(
        caller.submit({ token, moves: { 'db-a': 'new' } }),
      ).rejects.toThrow(/still being synced.*db-a/);
    });
  });

  describe('moving databases to another wave (13)', () => {
    async function firstRun(ids = ['db-a', 'db-b', 'db-c']) {
      const migrationId = randomUUID();
      const waveId = randomUUID();
      await writeInventoryRevision(
        migrationId,
        ids.map((id) => assessedRecord(id)),
      );
      const token = await startTask(caller, migrationId, {
        waveId,
        entityIds: ids,
      });
      return { migrationId, waveId, token, ids };
    }

    it('moves a database on a first run, without checking its settings, and reports it', async () => {
      const { migrationId, waveId, token } = await firstRun();
      await caller.update({
        token,
        databases: [settingsFor('db-a'), settingsFor('db-b')],
      });

      await expect(
        caller.submit({ token, moves: { 'db-c': 'new' } }),
      ).resolves.toMatchObject({ databaseCount: 2, manual: false });

      const roster = await readWaveRoster(migrationId, waveId);
      expect(roster?.entities['db-c']).toMatchObject({
        state: 'excluded',
        excludedBy: 'configure-execution-settings',
        movedOut: true,
      });
      const output = lastCallbackOutput();
      expect(output.movedEntities).toEqual({ 'db-c': 'new' });
      expect(Object.keys(output.excludedEntities)).toEqual(['db-c']);
    });

    it('lets a wave that mixed Hybrid Yes and No go on once one kind is moved', async () => {
      const { token } = await firstRun(['db-a', 'db-b']);
      await caller.update({
        token,
        databases: [settingsFor('db-a'), settingsFor('db-b', 'dba')],
      });
      await expect(caller.submit({ token })).rejects.toThrow(
        /Use the Wave column/,
      );

      await expect(
        caller.submit({ token, moves: { 'db-b': 'wave-2' } }),
      ).resolves.toMatchObject({ databaseCount: 1, manual: false });
    });

    it('refuses to move every database off the wave', async () => {
      const { token } = await firstRun(['db-a']);

      await expect(
        caller.submit({ token, moves: { 'db-a': 'new' } }),
      ).rejects.toThrow(/Keep at least one database/);
    });

    it('refuses to move a database that is not on the wave', async () => {
      const { token } = await firstRun(['db-a', 'db-b']);
      await caller.update({
        token,
        databases: [settingsFor('db-a'), settingsFor('db-b')],
      });

      await expect(
        caller.submit({ token, moves: { 'db-x': 'new' } }),
      ).rejects.toThrow(/db-x/);
    });

    it('leaves a moved database out of the tasks that read the fixed entity ids', async () => {
      const { migrationId, waveId, token, ids } = await firstRun();
      await caller.update({
        token,
        databases: [settingsFor('db-a'), settingsFor('db-b')],
      });
      await caller.submit({ token, moves: { 'db-c': 'new' } });

      expect(await withoutMovedOut(migrationId, waveId, ids)).toEqual([
        'db-a',
        'db-b',
      ]);
      // R1 later adds the rest to the roster and keeps the moved one out.
      const roster = await ensureWaveRoster(
        migrationId,
        waveId,
        ids.map((id) => assessedRecord(id)),
        ORACLE_EXECUTION_ROUTE.pathOf,
      );
      expect(roster.entities['db-c'].state).toBe('excluded');
      expect(roster.entities['db-a'].state).toBe('active');
    });

    it('counts the Hybrid settings of the waves a database can go to', async () => {
      const migrationId = randomUUID();
      await writeInventoryRevision(migrationId, [
        assessedRecord('db-a'),
        assessedRecord('db-b'),
        assessedRecord('db-c'),
        oracleDms('db-d', { tablesWithoutPk: 2 }),
      ]);
      const token = await startTask(caller, migrationId, {
        waveId: randomUUID(),
        entityIds: ['db-a', 'db-b', 'db-c', 'db-d'],
      });
      await caller.update({
        token,
        databases: [settingsFor('db-a'), settingsFor('db-b', 'dba')],
      });

      await expect(
        caller.getWaveModes({
          token,
          waves: [
            { id: 'w2', entityIds: ['db-a', 'db-b'] },
            { id: 'w3', entityIds: ['db-c', 'db-d'] },
          ],
        }),
      ).resolves.toEqual({
        waves: [
          { id: 'w2', hybrid: 1, manual: 1, unset: 0 },
          { id: 'w3', hybrid: 0, manual: 1, unset: 1 },
        ],
      });
    });
  });
});
