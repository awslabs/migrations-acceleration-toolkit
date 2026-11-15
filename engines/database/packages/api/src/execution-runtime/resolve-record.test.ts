/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';

const { mockFindRecordsAcrossScopes, mockFindAllLatestRecordsAcrossScopes } =
  vi.hoisted(() => ({
    mockFindRecordsAcrossScopes: vi.fn(),
    mockFindAllLatestRecordsAcrossScopes: vi.fn(),
  }));
vi.mock('../procedures/inventory-io.js', () => ({
  findRecordsAcrossScopes: mockFindRecordsAcrossScopes,
  findAllLatestRecordsAcrossScopes: mockFindAllLatestRecordsAcrossScopes,
}));

import {
  resolveExecutionRecords,
  resolveTargetOracleVersion,
} from './resolve-record.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

function makeRecord(dbIdentifier: string): IInventoryRecord {
  return { dbIdentifier } as unknown as IInventoryRecord;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveExecutionRecords', () => {
  it('resolves via findRecordsAcrossScopes when entityIds is provided', async () => {
    mockFindRecordsAcrossScopes.mockResolvedValue({
      records: [makeRecord('db-1')],
      missingIds: [],
    });

    const records = await resolveExecutionRecords(MIGRATION_ID, ['db-1']);

    expect(records.map((r) => r.dbIdentifier)).toEqual(['db-1']);
    expect(mockFindAllLatestRecordsAcrossScopes).not.toHaveBeenCalled();
  });

  it('falls back to findAllLatestRecordsAcrossScopes when entityIds is absent', async () => {
    mockFindAllLatestRecordsAcrossScopes.mockResolvedValue([
      makeRecord('db-1'),
    ]);

    const records = await resolveExecutionRecords(MIGRATION_ID, undefined);

    expect(records.map((r) => r.dbIdentifier)).toEqual(['db-1']);
    expect(mockFindRecordsAcrossScopes).not.toHaveBeenCalled();
  });

  it.each([undefined, []])(
    'refuses to guess the wave from a migration of several databases (entityIds %j)',
    async (entityIds) => {
      mockFindAllLatestRecordsAcrossScopes.mockResolvedValue([
        makeRecord('db-1'),
        makeRecord('db-2'),
      ]);

      await expect(
        resolveExecutionRecords(MIGRATION_ID, entityIds),
      ).rejects.toThrow(/without the wave's databases/);
    },
  );

  it('throws when an entity id is missing', async () => {
    mockFindRecordsAcrossScopes.mockResolvedValue({
      records: [],
      missingIds: ['db-missing'],
    });

    await expect(
      resolveExecutionRecords(MIGRATION_ID, ['db-missing']),
    ).rejects.toThrow(/db-missing/);
  });

  it('throws when no records are found at all', async () => {
    mockFindAllLatestRecordsAcrossScopes.mockResolvedValue([]);

    await expect(
      resolveExecutionRecords(MIGRATION_ID, undefined),
    ).rejects.toThrow(/No inventory records/);
  });

  it('returns every database of the wave', async () => {
    mockFindRecordsAcrossScopes.mockResolvedValue({
      records: [makeRecord('db-1'), makeRecord('db-2')],
      missingIds: [],
    });

    const records = await resolveExecutionRecords(MIGRATION_ID, [
      'db-1',
      'db-2',
    ]);

    expect(records.map((r) => r.dbIdentifier)).toEqual(['db-1', 'db-2']);
  });
});

describe('resolveTargetOracleVersion', () => {
  it('prefers the assessment recommendation', () => {
    expect(
      resolveTargetOracleVersion({
        dbIdentifier: 'db-1',
        recTargetVersion: 21,
      } as unknown as IInventoryRecord),
    ).toBe(21);
  });

  it('defaults to 19 for an unassessed record', () => {
    // 19 is the only major version RDS for Oracle offers for
    // oracle-se2/oracle-ee, and a 19c dump imports into anything 19c or newer.
    expect(
      resolveTargetOracleVersion({
        dbIdentifier: 'db-1',
      } as unknown as IInventoryRecord),
    ).toBe(19);
  });

  it('never falls back to dbEngineVersion, which is the SOURCE version', () => {
    // Substituting the Source version means "no downgrade" and reintroduces the
    // unreadable-dump failure whenever the Source is newer than the Target.
    expect(
      resolveTargetOracleVersion({
        dbIdentifier: 'db-1',
        dbEngineVersion: '23.0.0.0.0',
      } as unknown as IInventoryRecord),
    ).toBe(19);
  });

  it('rejects a target version RDS for Oracle does not offer', () => {
    expect(() =>
      resolveTargetOracleVersion({
        dbIdentifier: 'db-1',
        recTargetVersion: 12,
      } as unknown as IInventoryRecord),
    ).toThrow(/minimum supported major version is 19/);
  });
});
