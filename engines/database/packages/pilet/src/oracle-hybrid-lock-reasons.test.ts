/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { hybridLockReasons } from './oracle-hybrid-lock-reasons';

describe('hybridLockReasons', () => {
  it('names tables without a PK', () => {
    expect(
      hybridLockReasons({
        tablesWithoutPk: 2,
        dmsUnsupportedTypeTableCount: 0,
      }),
    ).toEqual([{ key: 'tablesWithoutPk', count: 2 }]);
  });

  it('names tables of a type DMS does not replicate', () => {
    expect(
      hybridLockReasons({
        tablesWithoutPk: 0,
        dmsUnsupportedTypeTableCount: 3,
      }),
    ).toEqual([{ key: 'dmsUnsupportedTypes', count: 3 }]);
  });

  // The engine locks when the count was not collected; say so rather than
  // showing a lock with no reason.
  it('names a count that was not collected', () => {
    for (const dmsUnsupportedTypeTableCount of [null, undefined]) {
      expect(
        hybridLockReasons({
          tablesWithoutPk: 0,
          dmsUnsupportedTypeTableCount,
        }),
      ).toEqual([{ key: 'dmsUnsupportedTypesNotCollected' }]);
    }
  });

  it('lists every cause that applies', () => {
    expect(
      hybridLockReasons({
        tablesWithoutPk: 1,
        dmsUnsupportedTypeTableCount: 4,
      }),
    ).toEqual([
      { key: 'tablesWithoutPk', count: 1 },
      { key: 'dmsUnsupportedTypes', count: 4 },
    ]);
  });
});
