/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The per-row "include in migration" switch, shared by every table that offers
 * it — "Review assessment issues" and "Review recommended migration".
 *
 * One definition on purpose: the two screens must offer the *same* control
 * (same switch, same label, same disabled rule, same per-row test id), and
 * duplicating the column definition is how they drift apart.
 *
 * Switching a row off never removes it. The record stays in the inventory
 * revision with `included: false` and stays on screen, dimmed — see
 * {@link excludedCellStyle} — so the exclusion is visible and reversible right
 * up until the task is submitted, at which point the switch is disabled.
 */
import React from 'react';
import Toggle from '@cloudscape-design/components/toggle';

import type { InventoryRecord } from './inventory-fields';

type TFn = (key: string, options?: Record<string, unknown>) => string;

/** Whether a record is still part of the migration (the default). */
export function isRecordIncluded(item: InventoryRecord): boolean {
  return item.included !== false;
}

/** Dimming applied to every cell of an excluded row, so it reads as struck off. */
export const excludedRowStyle: React.CSSProperties = { opacity: 0.45 };

/** `excludedRowStyle` for an excluded record, `undefined` otherwise. */
export function excludedCellStyle(
  item: InventoryRecord,
): React.CSSProperties | undefined {
  return isRecordIncluded(item) ? undefined : excludedRowStyle;
}

/**
 * Locate a record's index in `records` — the index every write is addressed by.
 *
 * Reference first: the table's `items` and the `records` handed to these
 * columns come from the same query data in both callers, so the row object IS
 * the record and this is exact.
 *
 * Falling back to `dbIdentifier` matters because the reference breaks whenever
 * a refetch replaces the array (and the id is what the per-row test ids use).
 * But the identifier is NOT guaranteed unique — it is optional on several
 * record types, and default PDB names like `ORCLPDB1` repeat across hosts, with
 * `clusterName`/`cdbName` telling them apart (the engine does not enforce
 * uniqueness within a batch). So a fallback match only counts when it is
 * unambiguous: an id that is missing, or shared by more than one row, returns
 * -1 and the caller renders the switch disabled rather than writing to whatever
 * row happened to come first — which would exclude a database the user never
 * touched.
 */
export function findRecordIndex(
  records: InventoryRecord[],
  item: InventoryRecord,
): number {
  const byReference = records.indexOf(item);
  if (byReference >= 0) return byReference;

  const id = item.dbIdentifier;
  if (!id) return -1;
  const matches = records.filter((r) => r.dbIdentifier === id);
  return matches.length === 1 ? records.indexOf(matches[0]) : -1;
}

/**
 * Resolve a row for a per-row action (edit, view, pricing link), together with
 * whether that action is safe to offer.
 *
 * Every one of those actions is addressed by record index, and
 * {@link findRecordIndex} returns -1 for a row it cannot pin down — a missing
 * or duplicated `dbIdentifier`. Handing -1 to an action is worse than doing
 * nothing: an edit modal opens on `records[-1]` (undefined) and can save with
 * `recordIndex: -1`, and a pricing estimate is built for no record at all. So
 * an unresolvable row gets the action disabled, exactly as the include switch
 * does — the rows this protects are the duplicate-identifier ones the lookup
 * was tightened for.
 */
export function resolveRowAction(
  records: InventoryRecord[] | undefined,
  item: InventoryRecord,
  options: {
    /**
     * A record write is already in flight. Every action that writes a record
     * is disabled while it is — `updateRecord` rebases each change onto the
     * latest revision, so two in parallel both start from the same one and the
     * later to land silently drops the earlier. The include switch and the
     * edit modal go through the same mutation, so it is not enough to guard
     * one of them: an edit saved while a toggle is in flight loses the
     * exclusion, and that database gets migrated.
     */
    pending?: boolean;
  } = {},
): { recordIndex: number; disabled: boolean } {
  const recordIndex = records ? findRecordIndex(records, item) : -1;
  return {
    recordIndex,
    disabled: recordIndex < 0 || !!options.pending,
  };
}

export interface IncludedColumnOptions {
  /** False once the task is submitted — the switch renders disabled. */
  editable: boolean;
  onToggleIncluded?: (recordIndex: number, included: boolean) => void;
  /** The rows the table is showing, used to resolve each row's record index. */
  records?: InventoryRecord[];
  /**
   * Whether a record write is already in flight. Every switch renders disabled
   * while it is, because the writes behind them cannot safely overlap:
   * `updateRecord` rebases each edit onto the latest revision and saves a new
   * one, so two in parallel both rebase onto the same revision and the second
   * to land silently drops the first. Flipping three rows quickly would persist
   * one exclusion and lose two — a database the user excluded would come back
   * after the refetch and be migrated.
   *
   * `ReviewAssessmentIssues.excludeIncomplete` already awaits its writes one by
   * one for exactly this reason; disabling the control is the same rule applied
   * to the switch the user drives by hand, and it shows them why they have to
   * wait rather than silently discarding the click.
   */
  pending?: boolean;
  t: TFn;
}

/**
 * Column definition for the include/exclude switch. Renders a disabled switch
 * — rather than nothing — when the task is read-only, so a finalized assessment
 * still shows which databases were excluded.
 */
export function buildIncludedColumnDef(options: IncludedColumnOptions) {
  const { editable, onToggleIncluded, records, pending, t } = options;
  return {
    id: 'included',
    header: t('common.included'),
    cell: (item: InventoryRecord) => {
      const { recordIndex: idx, disabled } = resolveRowAction(records, item, {
        pending,
      });
      const included = isRecordIncluded(item);
      if (!editable || !onToggleIncluded || disabled) {
        return (
          <Toggle
            checked={included}
            disabled
            ariaLabel={t('common.includedInMigrationAriaLabel')}
            data-testid={`toggle-included-${item.dbIdentifier}`}
          />
        );
      }
      return (
        <Toggle
          checked={included}
          onChange={({ detail }) => onToggleIncluded(idx, detail.checked)}
          ariaLabel={t('common.includeInMigrationAriaLabel')}
          data-testid={`toggle-included-${item.dbIdentifier}`}
        />
      );
    },
    width: 90,
  };
}
