/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import { saveDatabaseSettings } from '../procedures/inventory-io.test-support.js';
import { useTaskTestEnv } from '../procedures/task-state-store.test-support.js';
import {
  ensureWaveRoster,
  readWaveRoster,
  updateRosterStep,
  updateWaveRoster,
  waveRosterPath,
} from './wave-roster-store.js';
import { ORACLE_EXECUTION_ROUTE } from './oracle-execution-route.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const WAVE_ID = '11111111-1111-1111-1111-111111111111';

function record(
  dbIdentifier: string,
  strategy = 'oracle-data-pump',
): IInventoryRecord {
  return { dbIdentifier, recMigrationStrategy: strategy } as IInventoryRecord;
}

useTaskTestEnv();

describe('wave-roster-store', () => {
  it('refuses a wave id that is not a single path segment', () => {
    expect(() => waveRosterPath(MIGRATION_ID, '../x')).toThrow(
      /cannot be used as a store directory name/,
    );
  });

  it('creates the roster from the records, with each Path and mode', async () => {
    await saveDatabaseSettings(MIGRATION_ID, {
      'orcl-b': { executionMode: 'dba' },
    });

    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a']).toEqual({
      dbIdentifier: 'orcl-a',
      path: 'A',
      mode: 'hybrid',
      state: 'active',
      steps: {},
    });
    expect(roster.entities['orcl-b'].mode).toBe('dba');
    expect(await readWaveRoster(MIGRATION_ID, WAVE_ID)).toEqual(roster);
  });

  it("copies each database's Source host from the inventory", async () => {
    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [{ ...record('orcl-a'), sourceHost: 'source-ec2-a' }, record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a'].sourceHost).toBe('source-ec2-a');
    expect(roster.entities['orcl-b']).not.toHaveProperty('sourceHost');
  });

  it('keeps what an existing roster recorded and adds databases it lacks', async () => {
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-a', 'a1', {
      status: 'succeeded',
      attempts: 1,
    });

    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a'].steps.a1.status).toBe('succeeded');
    expect(roster.entities['orcl-b'].steps).toEqual({});
  });

  // Configure execution settings offers no re-run choice for a database no
  // task has run for, so nothing guards a mode change for it there.
  it('takes the current mode for a database no task has run for yet, and keeps it once one has', async () => {
    const saveModes = (a: 'dba' | 'hybrid', b: 'dba' | 'hybrid') =>
      saveDatabaseSettings(MIGRATION_ID, {
        'orcl-a': { executionMode: a },
        'orcl-b': { executionMode: b },
      });
    await saveModes('dba', 'dba');
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-a', 'a1', {
      status: 'succeeded',
      attempts: 1,
    });

    await saveModes('hybrid', 'hybrid');
    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a'].mode).toBe('dba');
    expect(roster.entities['orcl-b'].mode).toBe('hybrid');
  });

  it('keeps the mode of an excluded database', async () => {
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
      current!.entities['orcl-a'].state = 'excluded';
      return current;
    });
    await saveDatabaseSettings(MIGRATION_ID, {
      'orcl-a': { executionMode: 'dba' },
    });

    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a'].mode).toBe('hybrid');
  });

  it('keeps each database on its own Path in a wave holding both', async () => {
    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b', 'oracle-data-pump-and-aws-dms')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    expect(roster.entities['orcl-a'].path).toBe('A');
    expect(roster.entities['orcl-b'].path).toBe('B');
  });

  // A SQL Server server's path is who takes its backups, which its mode says.
  it('moves a database no task has run for yet to the path of its new mode', async () => {
    const pathOf = (_: unknown, mode: string) => `${mode}-path`;
    await saveDatabaseSettings(MIGRATION_ID, {
      sql1: { executionMode: 'dba' },
    });
    await ensureWaveRoster(MIGRATION_ID, WAVE_ID, [record('sql1')], pathOf);
    await saveDatabaseSettings(MIGRATION_ID, {
      sql1: { executionMode: 'hybrid' },
    });

    const roster = await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('sql1')],
      pathOf,
    );

    expect(roster.entities.sql1.path).toBe('hybrid-path');
  });

  it('records results from databases running side by side without losing one', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `orcl-${i}`);
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      ids.map((id) => record(id)),
      ORACLE_EXECUTION_ROUTE.pathOf,
    );

    await Promise.all(
      ids.map((id) =>
        updateRosterStep(MIGRATION_ID, WAVE_ID, id, 'a1', {
          status: 'succeeded',
          attempts: 1,
        }),
      ),
    );

    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    for (const id of ids) {
      expect(roster?.entities[id].steps.a1.status).toBe('succeeded');
    }
  });

  it('merges a step update into what is already recorded', async () => {
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-a', 'a2', {
      status: 'running',
      attempts: 1,
      importStarted: true,
    });
    const result = await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-a',
      'a2',
      {
        status: 'failed',
        message: 'boom',
      },
    );

    expect(result).toEqual({
      status: 'failed',
      attempts: 1,
      importStarted: true,
      message: 'boom',
    });
  });

  it('refuses a step update for a database that is not on the roster', async () => {
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await expect(
      updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-x', 'a1', {
        status: 'running',
      }),
    ).rejects.toThrow(/not on the roster/);
  });
});
