/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IRosterEntity, IWaveRoster } from '../schema/wave-roster.js';
import { summarizeSourceHosts } from './oracle-source-host-summary.js';

function entity(
  dbIdentifier: string,
  overrides: Partial<IRosterEntity> = {},
): IRosterEntity {
  return {
    dbIdentifier,
    path: 'A',
    mode: 'hybrid',
    sourceHost: 'host-1',
    state: 'active',
    steps: {},
    ...overrides,
  };
}

function roster(
  waveId: string,
  entities: IRosterEntity[],
  migrationId = 'm1',
): IWaveRoster {
  return {
    migrationId,
    waveId,
    createdAt: '2026-10-14T00:00:00.000Z',
    entities: Object.fromEntries(entities.map((e) => [e.dbIdentifier, e])),
  };
}

const done = { status: 'succeeded' as const, attempts: 1 };

describe('summarizeSourceHosts', () => {
  it("sums each host's Exports, both Paths together, leaving out DBA mode and excluded databases", () => {
    const wave = roster('w1', [
      entity('a1'),
      entity('b1', { path: 'B' }),
      entity('a2', { sourceHost: 'HOST-2 ' }),
      entity('dba', { mode: 'dba' }),
      entity('gone', { state: 'excluded' }),
    ]);

    const hosts = summarizeSourceHosts(
      wave,
      { a1: 10, b1: 5, a2: 7, dba: 100, gone: 100 },
      [wave],
    );

    expect(hosts).toEqual([
      expect.objectContaining({
        host: 'host-1',
        exportDatabases: ['a1', 'b1'],
        exportGb: 15,
      }),
      expect.objectContaining({
        host: 'HOST-2 ',
        exportDatabases: ['a2'],
        exportGb: 7,
      }),
    ]);
  });

  it('counts the dumps of this wave still on the host, and drops a host with nothing left to export', () => {
    const wave = roster('w1', [
      entity('retry'),
      entity('waiting', { steps: { 'a1-data-pump-export': done } }),
      entity('imported', {
        steps: { 'a1-data-pump-export': done, 'a2-import-to-rds': done },
      }),
      entity('elsewhere', {
        sourceHost: 'host-2',
        steps: { 'a1-data-pump-export': done },
      }),
    ]);

    const hosts = summarizeSourceHosts(
      wave,
      { retry: 10, waiting: 4, imported: 50, elsewhere: 3 },
      [wave],
    );

    expect(hosts).toEqual([
      expect.objectContaining({
        host: 'host-1',
        exportDatabases: ['retry'],
        exportGb: 10,
        leftoverDatabases: ['waiting'],
        leftoverGb: 4,
      }),
    ]);
  });

  it('names a database whose size the inventory does not have instead of counting it as 0', () => {
    const wave = roster('w1', [entity('a1'), entity('a2')]);

    const [host] = summarizeSourceHosts(wave, { a1: 10 }, [wave]);

    expect(host.exportGb).toBe(10);
    expect(host.sizeUnknown).toEqual(['a2']);
  });

  it("warns of another wave's CDC on the same host, from any migration, but not this wave's own", () => {
    const cdc = {
      'ab3-start-dms-cdc': done,
    };
    const wave = roster('w1', [
      entity('a1'),
      entity('own-cdc', { path: 'B', steps: { ...cdc } }),
    ]);
    const other = roster('w2', [
      entity('b9', { path: 'B', steps: { ...cdc } }),
      entity('stopped', {
        path: 'B',
        steps: { ...cdc, 'af1-final-cdc-wait': done },
      }),
      entity('other-host', { path: 'B', sourceHost: 'host-2', steps: cdc }),
    ]);
    const otherMigration = roster(
      'w3',
      [entity('c1', { path: 'B', sourceHost: 'HOST-1', steps: cdc })],
      'm2',
    );

    const [host] = summarizeSourceHosts(wave, {}, [
      wave,
      other,
      otherMigration,
    ]);

    expect(host.otherWaveCdc).toEqual([
      { migrationId: 'm1', waveId: 'w2', dbIdentifier: 'b9' },
      { migrationId: 'm2', waveId: 'w3', dbIdentifier: 'c1' },
    ]);
  });

  it('does not match databases with no recorded host across waves', () => {
    const wave = roster('w1', [entity('same', { sourceHost: undefined })]);
    const other = roster(
      'w1',
      [
        entity('same', {
          sourceHost: undefined,
          path: 'B',
          steps: { 'ab3-start-dms-cdc': done },
        }),
      ],
      'm2',
    );

    const [host] = summarizeSourceHosts(wave, {}, [wave, other]);

    expect(host.host).toBeUndefined();
    expect(host.otherWaveCdc).toEqual([]);
  });
});
