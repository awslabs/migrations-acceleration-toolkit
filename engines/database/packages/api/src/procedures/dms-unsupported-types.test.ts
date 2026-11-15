/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { applyDmsUnsupportedTypeEdit } from './dms-unsupported-types.js';

describe('applyDmsUnsupportedTypeEdit', () => {
  const old = {
    dbIdentifier: 'db-a',
    dmsUnsupportedTypeTableCount: 2,
    dmsUnsupportedTypeTables: ['APP.DOCS', 'APP.GEO'],
  };

  it('keeps the collected values through an edit that does not touch them', () => {
    expect(
      applyDmsUnsupportedTypeEdit(old, { dbIdentifier: 'db-a', tableCount: 9 }),
    ).toEqual({
      dbIdentifier: 'db-a',
      tableCount: 9,
      dmsUnsupportedTypeTableCount: 2,
      dmsUnsupportedTypeTables: ['APP.DOCS', 'APP.GEO'],
    });
  });

  it('accepts the same values sent back unchanged', () => {
    expect(applyDmsUnsupportedTypeEdit(old, { ...old })).toEqual(old);
  });

  // A count edited to 0 would turn Hybrid on over tables DMS would empty.
  it('refuses a changed count', () => {
    expect(() =>
      applyDmsUnsupportedTypeEdit(old, {
        ...old,
        dmsUnsupportedTypeTableCount: 0,
      }),
    ).toThrow(/cannot be edited/);
  });

  it('refuses a changed list', () => {
    expect(() =>
      applyDmsUnsupportedTypeEdit(old, {
        ...old,
        dmsUnsupportedTypeTables: ['APP.DOCS'],
      }),
    ).toThrow(/cannot be edited/);
  });

  it('leaves a count that was never collected unset', () => {
    expect(
      applyDmsUnsupportedTypeEdit(
        { dbIdentifier: 'db-a' },
        { dbIdentifier: 'db-a', dmsUnsupportedTypeTables: [] },
      ),
    ).toEqual({
      dbIdentifier: 'db-a',
      dmsUnsupportedTypeTableCount: undefined,
      dmsUnsupportedTypeTables: [],
    });
  });
});
