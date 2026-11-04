/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  entityIdOf,
  entityNameOf,
  entityStatusOf,
  toInventoryEntities,
  METADATA_FIELDS,
  dimensionDeclarations,
} from './inventory-entities.js';

describe('entityIdOf', () => {
  it('uses dbIdentifier for Oracle records', () => {
    expect(entityIdOf({ dbIdentifier: 'orcl-1' }, 0)).toBe('orcl-1');
  });

  it('uses serverName for SQL Server records', () => {
    expect(entityIdOf({ serverName: 'sql-a' }, 0)).toBe('sql-a');
  });

  it('prefers dbIdentifier when both are present', () => {
    expect(entityIdOf({ dbIdentifier: 'orcl-1', serverName: 'sql-a' }, 0)).toBe(
      'orcl-1',
    );
  });

  it('falls back to a positional id when neither is present', () => {
    expect(entityIdOf({}, 3)).toBe('db-3');
  });
});

describe('entityNameOf', () => {
  it('uses the natural identifier as the name', () => {
    expect(entityNameOf({ dbIdentifier: 'orcl-1' }, 0)).toBe('orcl-1');
    expect(entityNameOf({ serverName: 'sql-a' }, 0)).toBe('sql-a');
  });

  it('falls back to a positional label (1-based)', () => {
    expect(entityNameOf({}, 0)).toBe('Database 1');
    expect(entityNameOf({}, 4)).toBe('Database 5');
  });
});

describe('entityStatusOf', () => {
  it('promotes only successfully-assessed records to assessed', () => {
    expect(entityStatusOf({ assessmentStatus: 'success' }, 'discovered')).toBe(
      'assessed',
    );
  });

  it('keeps a failed record at the stage default (not a terminal failed)', () => {
    expect(entityStatusOf({ assessmentStatus: 'failure' }, 'discovered')).toBe(
      'discovered',
    );
  });

  it('uses the stage default when there is no assessment outcome yet', () => {
    expect(entityStatusOf({}, 'discovered')).toBe('discovered');
    expect(entityStatusOf({}, 'assessed')).toBe('assessed');
  });

  it('marks an excluded record as skipped, regardless of assessment outcome', () => {
    expect(entityStatusOf({ included: false }, 'discovered')).toBe('skipped');
    expect(
      entityStatusOf(
        { included: false, assessmentStatus: 'success' },
        'assessed',
      ),
    ).toBe('skipped');
  });

  it('marks a SQL Server server whose Migration Databases are None as skipped, as it is only assessed, but not one without the list', () => {
    const server = { sourceEngine: 'sqlserver', assessmentStatus: 'success' };
    expect(
      entityStatusOf({ ...server, migrationDatabases: [] }, 'assessed'),
    ).toBe('skipped');
    expect(
      entityStatusOf({ ...server, migrationDatabases: ['Sales'] }, 'assessed'),
    ).toBe('assessed');
    expect(entityStatusOf(server, 'assessed')).toBe('assessed');
  });
});

describe('toInventoryEntities', () => {
  it('maps a record to the platform inventory contract shape', () => {
    const [entity] = toInventoryEntities(
      [
        {
          dbIdentifier: 'orcl-1',
          storageUsedGb: 500,
          assessmentStatus: 'success',
        },
      ],
      'discovered',
    );
    expect(entity).toMatchObject({
      id: 'orcl-1',
      name: 'orcl-1',
      resource_id: 'orcl-1',
      resource_type: 'database',
      status: 'assessed',
    });
    // Curated metadata carries the reportable fields.
    expect(entity.metadata.storageUsedGb).toBe(500);
  });

  it('emits excluded records as skipped rather than dropping them', () => {
    const entities = toInventoryEntities(
      [
        { dbIdentifier: 'keep' },
        { dbIdentifier: 'excluded', included: false },
        { dbIdentifier: 'keep-too', included: true },
      ],
      'discovered',
    );
    expect(entities.map((e) => e.id)).toEqual(['keep', 'excluded', 'keep-too']);
    expect(entities.map((e) => e.status)).toEqual([
      'discovered',
      'skipped',
      'discovered',
    ]);
  });

  it('applies per-item status across a mixed batch', () => {
    const entities = toInventoryEntities(
      [
        { dbIdentifier: 'ok', assessmentStatus: 'success' },
        { dbIdentifier: 'bad', assessmentStatus: 'failure' },
        { dbIdentifier: 'pending' },
      ],
      'discovered',
    );
    expect(entities.map((e) => e.status)).toEqual([
      'assessed',
      'discovered',
      'discovered',
    ]);
  });

  it('positional fallbacks index against the full record list', () => {
    const entities = toInventoryEntities(
      [{ included: false }, {}, {}],
      'discovered',
    );
    // No records are dropped, so indices follow the original list.
    expect(entities.map((e) => e.id)).toEqual(['db-0', 'db-1', 'db-2']);
    expect(entities.map((e) => e.name)).toEqual([
      'Database 1',
      'Database 2',
      'Database 3',
    ]);
    expect(entities[0].status).toBe('skipped');
  });
});

describe('METADATA_FIELDS', () => {
  const keys = METADATA_FIELDS.map((f) => f.key);

  it('exposes both halves of the recommended target as dimensions', () => {
    // The platform/license split moved the licence model out of
    // `recTargetPlatform`, so a dashboard grouping by platform alone stopped
    // separating License Included from BYOL/BYOM — including the
    // cost-by-platform widget, where that difference is the whole point.
    expect(keys).toContain('recTargetPlatform');
    expect(keys).toContain('recLicenseModel');
  });

  it('declares every metadata field as a dimension path', () => {
    for (const key of keys) {
      expect(dimensionDeclarations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: `$.metadata.${key}` }),
        ]),
      );
    }
  });
});
