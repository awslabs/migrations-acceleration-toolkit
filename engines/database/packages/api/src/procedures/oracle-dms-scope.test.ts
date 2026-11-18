/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  applyTablesWithoutPkListEdit,
  scopedDmsUnsupportedTypeTableCount,
  scopedTablesWithoutPk,
} from './oracle-dms-scope.js';

/** The counts of a database whose every cause lies in SH, outside CO and HR. */
function record(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    migrationSchemas: ['CO', 'HR'],
    tablesWithoutPk: 3,
    tablesWithoutPkTables: ['SH.COSTS', 'SH.DR$SUP_TEXT_IDX$K', 'SH.SALES'],
    dmsUnsupportedTypeTableCount: 2,
    dmsUnsupportedTypeTables: ['SH.DR$SUP_TEXT_IDX$K', 'SH.DR$SUP_TEXT_IDX$U'],
    ...overrides,
  } as IInventoryRecord;
}

describe('scopedTablesWithoutPk', () => {
  it('counts only the tables in the migration schemas', () => {
    expect(scopedTablesWithoutPk(record())).toBe(0);
    expect(
      scopedTablesWithoutPk(record({ migrationSchemas: ['CO', 'HR', 'SH'] })),
    ).toBe(3);
  });

  it('counts a table of the same name in two schemas once per schema', () => {
    expect(
      scopedTablesWithoutPk(
        record({
          migrationSchemas: ['CO', 'HR'],
          tablesWithoutPk: 3,
          tablesWithoutPkTables: ['CO.WL_LOG', 'HR.WL_LOG', 'SH.SALES'],
        }),
      ),
    ).toBe(2);
  });

  it('compares the names in upper case', () => {
    expect(
      scopedTablesWithoutPk(
        record({
          migrationSchemas: ['sh'],
          tablesWithoutPk: 1,
          tablesWithoutPkTables: ['SH.SALES'],
        }),
      ),
    ).toBe(1);
    // A quoted lower-case owner is counted in, never left out.
    expect(
      scopedTablesWithoutPk(
        record({
          migrationSchemas: ['SH'],
          tablesWithoutPk: 1,
          tablesWithoutPkTables: ['sh.SALES'],
        }),
      ),
    ).toBe(1);
  });

  it('keeps a count of 0 at 0', () => {
    expect(
      scopedTablesWithoutPk(
        record({ tablesWithoutPk: 0, tablesWithoutPkTables: [] }),
      ),
    ).toBe(0);
  });

  describe('uses the collected count when the narrowing cannot be trusted', () => {
    it('with no list (an older inventory or a hand-made CSV)', () => {
      expect(
        scopedTablesWithoutPk(
          record({ tablesWithoutPk: 7, tablesWithoutPkTables: [] }),
        ),
      ).toBe(7);
      expect(
        scopedTablesWithoutPk(
          record({ tablesWithoutPk: 7, tablesWithoutPkTables: undefined }),
        ),
      ).toBe(7);
    });

    it('with a list truncated at the collector limit', () => {
      expect(
        scopedTablesWithoutPk(
          record({
            tablesWithoutPk: 703,
            tablesWithoutPkTables: ['SH.COSTS', 'SH.SALES'],
          }),
        ),
      ).toBe(703);
    });

    it('with a count edited by hand away from the list', () => {
      expect(scopedTablesWithoutPk(record({ tablesWithoutPk: 1 }))).toBe(1);
      expect(scopedTablesWithoutPk(record({ tablesWithoutPk: 5 }))).toBe(5);
    });

    it('with no migration schemas', () => {
      expect(scopedTablesWithoutPk(record({ migrationSchemas: [] }))).toBe(3);
    });

    it('with a migration schema that is not a plain Oracle identifier', () => {
      expect(
        scopedTablesWithoutPk(record({ migrationSchemas: ['CO; HR'] })),
      ).toBe(3);
      expect(
        scopedTablesWithoutPk(record({ migrationSchemas: ['CO', 'H R'] })),
      ).toBe(3);
    });

    it('with an entry that is not OWNER.TABLE', () => {
      for (const bad of ['SALES', '.SALES', 'SH.', 'S H.SALES', '"SH".SALES']) {
        expect(
          scopedTablesWithoutPk(
            record({
              tablesWithoutPk: 3,
              tablesWithoutPkTables: ['SH.COSTS', bad, 'SH.SALES'],
            }),
          ),
        ).toBe(3);
      }
    });
  });

  it('does not mind an unusual table name under a plain owner', () => {
    expect(
      scopedTablesWithoutPk(
        record({
          tablesWithoutPk: 2,
          tablesWithoutPkTables: ['SH.BIN$HGnc55/7rRPgQPeM/qQoRw==$0', 'HR.T'],
        }),
      ),
    ).toBe(1);
  });
});

describe('scopedDmsUnsupportedTypeTableCount', () => {
  it('counts only the tables in the migration schemas', () => {
    expect(scopedDmsUnsupportedTypeTableCount(record())).toBe(0);
    expect(
      scopedDmsUnsupportedTypeTableCount(record({ migrationSchemas: ['SH'] })),
    ).toBe(2);
  });

  it('stays undefined when not collected', () => {
    expect(
      scopedDmsUnsupportedTypeTableCount(
        record({
          dmsUnsupportedTypeTableCount: undefined,
          dmsUnsupportedTypeTables: [],
        }),
      ),
    ).toBeUndefined();
  });

  it('uses the collected count when the list is not complete', () => {
    expect(
      scopedDmsUnsupportedTypeTableCount(
        record({ dmsUnsupportedTypeTables: [] }),
      ),
    ).toBe(2);
  });
});

describe('applyTablesWithoutPkListEdit', () => {
  const old = {
    dbIdentifier: 'db-a',
    tablesWithoutPk: 2,
    tablesWithoutPkTables: ['SH.COSTS', 'SH.SALES'],
  };

  it('keeps the collected list through an edit that does not touch it', () => {
    expect(
      applyTablesWithoutPkListEdit(old, {
        dbIdentifier: 'db-a',
        tableCount: 9,
      }),
    ).toEqual({
      dbIdentifier: 'db-a',
      tableCount: 9,
      tablesWithoutPkTables: ['SH.COSTS', 'SH.SALES'],
    });
  });

  it('accepts the same list sent back unchanged', () => {
    expect(applyTablesWithoutPkListEdit(old, { ...old })).toEqual(old);
  });

  // Taking a table off would turn Hybrid on over it.
  it('refuses a changed list', () => {
    expect(() =>
      applyTablesWithoutPkListEdit(old, {
        ...old,
        tablesWithoutPkTables: ['SH.COSTS'],
      }),
    ).toThrow(/cannot be edited/);
  });
});
