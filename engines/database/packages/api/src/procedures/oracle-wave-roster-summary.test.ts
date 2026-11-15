/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';

const { mockResolveExecutionRecords } = vi.hoisted(() => ({
  mockResolveExecutionRecords: vi.fn(),
}));
vi.mock('../execution-runtime/resolve-record.js', () => ({
  resolveExecutionRecords: mockResolveExecutionRecords,
}));

import { t } from '../init.js';
import { waveRosterSummary } from './oracle-wave-roster-summary.js';
import {
  readWaveRoster,
  updateRosterStep,
  updateWaveRoster,
} from '../execution-runtime/wave-roster-store.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const WAVE_ID = '11111111-1111-1111-1111-111111111111';
const PATH_B = 'oracle-data-pump-and-aws-dms';
const caller = t.createCallerFactory(t.router({ init: waveRosterSummary }))({});

function record(
  dbIdentifier: string,
  strategy = 'oracle-data-pump',
): IInventoryRecord {
  return { dbIdentifier, recMigrationStrategy: strategy } as IInventoryRecord;
}

const WAVE = [record('orcl-a1'), record('orcl-a2'), record('orcl-b1', PATH_B)];

function summarize() {
  mockResolveExecutionRecords.mockResolvedValue(WAVE);
  return caller.init({
    token: randomUUID(),
    migrationId: MIGRATION_ID,
    waveId: WAVE_ID,
    input: { entityIds: WAVE.map((r) => r.dbIdentifier) },
  });
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  process.env.DATA_DIR = tmpDir;
});

afterEach(async () => {
  delete process.env.DATA_DIR;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('waveRosterSummary', () => {
  it('offers both entries and the CDC section to a fresh mixed wave, and creates its roster', async () => {
    expect(await summarize()).toEqual({
      eligible: { UB1: 1, UA1: 2, AB3: 1, A1: 3, AQ7: 0 },
    });
    expect(await readWaveRoster(MIGRATION_ID, WAVE_ID)).not.toBeNull();
  });

  it('offers again only the entry of the databases whose Export failed', async () => {
    await summarize();
    for (const id of ['orcl-a1', 'orcl-b1']) {
      await updateRosterStep(MIGRATION_ID, WAVE_ID, id, 'a1-data-pump-export', {
        status: 'succeeded',
        attempts: 1,
      });
    }
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-a2',
      'a1-data-pump-export',
      {
        status: 'failed',
        attempts: 1,
      },
    );

    expect((await summarize()).eligible).toMatchObject({ UB1: 0, UA1: 1 });
  });

  it('skips the CDC section once every Path B database is through it', async () => {
    await summarize();
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-b1',
      'af1-final-cdc-wait',
      {
        status: 'succeeded',
        attempts: 1,
      },
    );

    expect((await summarize()).eligible.AB3).toBe(0);
  });

  it('does not count an excluded database', async () => {
    await summarize();
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
      if (!current) return null;
      current.entities['orcl-b1'].state = 'excluded';
      return current;
    });

    expect((await summarize()).eligible).toEqual({
      UB1: 0,
      UA1: 2,
      AB3: 0,
      A1: 2,
      AQ7: 0,
    });
  });

  it('sends the wave down every branch instead of failing when the roster cannot be counted', async () => {
    mockResolveExecutionRecords.mockRejectedValue(
      new Error('No inventory record found for entity ids: orcl-x'),
    );

    const result = await caller.init({
      token: randomUUID(),
      migrationId: MIGRATION_ID,
      waveId: WAVE_ID,
      input: { entityIds: ['orcl-x'] },
    });

    expect(result).toEqual({
      eligible: { UB1: 1, UA1: 1, AB3: 1, A1: 1, AQ7: 1 },
      rosterError: 'No inventory record found for entity ids: orcl-x',
    });
  });
});
