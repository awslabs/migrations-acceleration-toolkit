/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { applyTablesWithoutKeyEdit } from './tables-without-key.js';

describe('applyTablesWithoutKeyEdit', () => {
  const old = {
    tablesWithoutKeyCount: 2,
    tablesWithoutKey: ['APP.A', 'APP.B'],
  };

  // An old cached UI still offers the count; dropping its edit silently
  // would look like a successful save.
  it('refuses an edited count while the list is unchanged', () => {
    expect(() =>
      applyTablesWithoutKeyEdit(old, { ...old, tablesWithoutKeyCount: 0 }),
    ).toThrow(/cannot be changed directly/);
  });

  it('accepts the count sent back unchanged', () => {
    expect(
      applyTablesWithoutKeyEdit(old, { ...old }).tablesWithoutKeyCount,
    ).toBe(2);
  });

  it('keeps "not collected" when neither field was touched', () => {
    expect(
      applyTablesWithoutKeyEdit(
        { tablesWithoutKey: [] },
        { tablesWithoutKey: [] },
      ).tablesWithoutKeyCount,
    ).toBeUndefined();
  });

  it('refuses a count added to a record that had none', () => {
    expect(() =>
      applyTablesWithoutKeyEdit(
        { tablesWithoutKey: [] },
        { tablesWithoutKey: [], tablesWithoutKeyCount: 0 },
      ),
    ).toThrow(/cannot be changed directly/);
  });

  it('follows the edited list, trimmed', () => {
    expect(
      applyTablesWithoutKeyEdit(old, { tablesWithoutKey: [' APP.A '] }),
    ).toMatchObject({ tablesWithoutKey: ['APP.A'], tablesWithoutKeyCount: 1 });
  });

  it('treats a cleared list as the operator saying there are none', () => {
    expect(
      applyTablesWithoutKeyEdit(old, { tablesWithoutKey: [] }),
    ).toMatchObject({ tablesWithoutKey: [], tablesWithoutKeyCount: 0 });
  });

  it('refuses entries that are not OWNER.TABLE identifiers', () => {
    expect(() =>
      applyTablesWithoutKeyEdit(old, { tablesWithoutKey: ['0', 'APP.My T'] }),
    ).toThrow(/0, APP\.My T/);
  });
});
