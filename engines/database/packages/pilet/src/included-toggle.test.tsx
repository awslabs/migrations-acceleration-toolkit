/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The per-row include/exclude switch shared by "Review assessment issues" and
 * "Review recommended migration". Cloudscape's `Toggle` is mocked out — what
 * matters here is the props the column hands it (checked / disabled / test id)
 * and which record index the change reports, not how the switch looks.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@cloudscape-design/components/toggle', () => ({
  default: ({
    checked,
    disabled,
    onChange,
    ...rest
  }: {
    checked: boolean;
    disabled?: boolean;
    onChange?: (e: { detail: { checked: boolean } }) => void;
    [key: string]: unknown;
  }) =>
    React.createElement('toggle-switch', {
      'data-checked': String(checked),
      'data-disabled': String(!!disabled),
      'data-interactive': String(!!onChange),
      'data-testid': rest['data-testid'],
    }),
}));

const {
  buildIncludedColumnDef,
  excludedCellStyle,
  findRecordIndex,
  isRecordIncluded,
  resolveRowAction,
} = await import('./included-toggle');

import type { InventoryRecord } from './inventory-fields';

const t = (key: string) => key;

function rec(dbIdentifier: string, included?: boolean): InventoryRecord {
  return {
    dbIdentifier,
    ...(included === undefined ? {} : { included }),
  } as InventoryRecord;
}

/** Render a column's cell for one row and read back the mocked switch props. */
function renderCell(
  column: ReturnType<typeof buildIncludedColumnDef>,
  item: InventoryRecord,
): Record<string, string> {
  const html = renderToStaticMarkup(
    <>{column.cell(item) as React.ReactNode}</>,
  );
  const attrs: Record<string, string> = {};
  for (const [, name, value] of html.matchAll(/([\w-]+)="([^"]*)"/g)) {
    attrs[name] = value;
  }
  return attrs;
}

describe('isRecordIncluded', () => {
  it('treats a record with no flag as included', () => {
    // CSV inventories commonly omit the column; omission must not silently drop
    // a database from the migration.
    expect(isRecordIncluded(rec('db-1'))).toBe(true);
    expect(isRecordIncluded(rec('db-1', true))).toBe(true);
    expect(isRecordIncluded(rec('db-1', false))).toBe(false);
  });
});

describe('excludedCellStyle', () => {
  it('dims an excluded row and leaves an included one alone', () => {
    expect(excludedCellStyle(rec('db-1', false))).toEqual({ opacity: 0.45 });
    expect(excludedCellStyle(rec('db-1'))).toBeUndefined();
  });
});

describe('findRecordIndex', () => {
  it('resolves the row by reference when it is the same object', () => {
    const records = [rec('a'), rec('b'), rec('c')];
    expect(findRecordIndex(records, records[1])).toBe(1);
  });

  it('falls back to the database identifier across a refetch', () => {
    // The row objects are replaced wholesale on every query refetch, so a
    // reference-only lookup would return -1 and the switch would go dead.
    const records = [rec('a'), rec('b'), rec('c')];
    expect(findRecordIndex(records, { ...records[1] })).toBe(1);
    expect(findRecordIndex(records, rec('missing'))).toBe(-1);
  });

  it('refuses an ambiguous identifier rather than picking the first row', () => {
    // `dbIdentifier` is not guaranteed unique — default PDB names repeat across
    // hosts. Matching the first row would exclude a database the user never
    // touched, so an ambiguous lookup has to fail and disable the switch.
    const records = [rec('ORCLPDB1'), rec('other'), rec('ORCLPDB1')];
    expect(findRecordIndex(records, { ...records[0] })).toBe(-1);
    // The exact row object is still resolvable — identity beats the ambiguity.
    expect(findRecordIndex(records, records[2])).toBe(2);
  });

  it('refuses a record with no identifier', () => {
    const records = [rec('a'), {} as InventoryRecord];
    expect(findRecordIndex(records, {} as InventoryRecord)).toBe(-1);
  });
});

describe('resolveRowAction', () => {
  it('offers the action for a row it can pin down', () => {
    const records = [rec('a'), rec('b')];
    expect(resolveRowAction(records, records[1])).toEqual({
      recordIndex: 1,
      disabled: false,
    });
  });

  it('disables the action while a record write is in flight', () => {
    // Not just the include switch: the edit modal goes through the same
    // `updateRecord` mutation, which rebases each change onto the latest
    // revision — so an edit saved during a toggle starts from the same revision
    // and drops the exclusion, and that database gets migrated.
    const records = [rec('a'), rec('b')];
    expect(resolveRowAction(records, records[1], { pending: true })).toEqual({
      recordIndex: 1,
      disabled: true,
    });
    // The index is still reported, so a caller can keep rendering the row.
    expect(resolveRowAction(records, records[1], { pending: false })).toEqual({
      recordIndex: 1,
      disabled: false,
    });
  });

  it('disables the action for an ambiguous or unknown row', () => {
    // -1 handed to an edit opens the modal on records[-1] (undefined) and can
    // save with recordIndex: -1; handed to the pricing link it builds an
    // estimate for no record. Disabling is the only safe answer.
    const duplicated = [rec('ORCLPDB1'), rec('ORCLPDB1')];
    expect(resolveRowAction(duplicated, { ...duplicated[0] })).toEqual({
      recordIndex: -1,
      disabled: true,
    });
    expect(resolveRowAction([rec('a')], rec('elsewhere'))).toEqual({
      recordIndex: -1,
      disabled: true,
    });
    expect(resolveRowAction(undefined, rec('a'))).toEqual({
      recordIndex: -1,
      disabled: true,
    });
  });
});

describe('buildIncludedColumnDef', () => {
  const records = [rec('kept'), rec('dropped', false)];

  it('renders an interactive switch per row while the task is editable', () => {
    const column = buildIncludedColumnDef({
      editable: true,
      onToggleIncluded: () => {},
      records,
      t,
    });

    expect(renderCell(column, records[0])).toMatchObject({
      'data-checked': 'true',
      'data-disabled': 'false',
      'data-interactive': 'true',
      'data-testid': 'toggle-included-kept',
    });
    expect(renderCell(column, records[1])).toMatchObject({
      'data-checked': 'false',
      'data-disabled': 'false',
      'data-testid': 'toggle-included-dropped',
    });
  });

  it('reports the row index the record sits at', () => {
    const calls: [number, boolean][] = [];
    const column = buildIncludedColumnDef({
      editable: true,
      onToggleIncluded: (idx, included) => calls.push([idx, included]),
      records,
      t,
    });

    const cell = column.cell(records[1]) as React.ReactElement<{
      onChange: (e: { detail: { checked: boolean } }) => void;
    }>;
    cell.props.onChange({ detail: { checked: true } });

    expect(calls).toEqual([[1, true]]);
  });

  it('renders a disabled switch once the task is read-only', () => {
    // Requirement: after Finalize the control greys out but still shows which
    // databases were excluded — so it must render, not disappear.
    const column = buildIncludedColumnDef({ editable: false, records, t });

    expect(renderCell(column, records[1])).toMatchObject({
      'data-checked': 'false',
      'data-disabled': 'true',
      'data-interactive': 'false',
      'data-testid': 'toggle-included-dropped',
    });
  });

  it('disables every switch while a record write is in flight', () => {
    // updateRecord rebases each edit onto the latest revision, so two in
    // parallel both rebase onto the same one and the second to land drops the
    // first — a user flipping rows quickly would lose exclusions.
    const column = buildIncludedColumnDef({
      editable: true,
      onToggleIncluded: () => {},
      records,
      pending: true,
      t,
    });

    expect(renderCell(column, records[0])).toMatchObject({
      'data-checked': 'true',
      'data-disabled': 'true',
      'data-interactive': 'false',
    });
    // Still shows each row's current state while it waits.
    expect(renderCell(column, records[1])).toMatchObject({
      'data-checked': 'false',
      'data-disabled': 'true',
    });
  });

  it('disables the switch for a row it cannot locate', () => {
    // No resolvable index means no safe record to write back to.
    const column = buildIncludedColumnDef({
      editable: true,
      onToggleIncluded: () => {},
      records,
      t,
    });

    expect(renderCell(column, rec('not-in-table'))).toMatchObject({
      'data-disabled': 'true',
      'data-interactive': 'false',
    });
  });
});
