/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IRevisionHistory } from '../schema/revision-history.js';
import {
  RECOMMENDATION_OVERRIDE_KEYS,
  isRdsLicenseModel,
  normalizeTargetPlatform,
  type RecommendationOverrides,
} from '../assessment-workflows/types.js';

/**
 * The most-recent edit source for a single `(dbIdentifier, fieldKey)` pair,
 * derived from a scan of the revision history. `lastManualIdx` /
 * `lastNonManualIdx` are positional indices into the (chronologically ordered)
 * history entries — `-1` when the field was never touched by that source.
 */
export interface FieldEditState {
  dbIdentifier: string;
  fieldKey: string;
  lastManualIdx: number;
  lastNonManualIdx: number;
}

/**
 * Scan a revision history and, for every `(dbIdentifier, fieldKey)` pair that
 * was ever touched, report the positional index of its last `manual` edit and
 * its last non-manual (`assessment` / `file_upload`) edit.
 *
 * This is the single source of truth for reasoning about manual edits vs
 * system-generated values. Callers interpret the indices:
 * - last touch is manual  → an active manual override (`lastManualIdx > lastNonManualIdx`)
 * - manual then overridden → a conflict           (`lastNonManualIdx > lastManualIdx`)
 *
 * The caller is responsible for scoping `history` (e.g. filtering entries to a
 * sub-workflow's `activityId`) before passing it in.
 */
export function scanFieldEditStates(
  history: IRevisionHistory,
): FieldEditState[] {
  // Track the latest manual/non-manual index per composite key as we walk the
  // entries in order, so a single pass is sufficient.
  const states = new Map<string, FieldEditState>();
  for (let i = 0; i < history.entries.length; i++) {
    const entry = history.entries[i];
    const isManual = entry.editSource === 'manual';
    for (const rc of entry.recordChanges) {
      for (const change of rc.changes) {
        const compositeKey = `${rc.dbIdentifier}\0${change.fieldKey}`;
        let state = states.get(compositeKey);
        if (!state) {
          state = {
            dbIdentifier: rc.dbIdentifier,
            fieldKey: change.fieldKey,
            lastManualIdx: -1,
            lastNonManualIdx: -1,
          };
          states.set(compositeKey, state);
        }
        if (isManual) {
          state.lastManualIdx = i;
        } else {
          state.lastNonManualIdx = i;
        }
      }
    }
  }
  return Array.from(states.values());
}

/**
 * Fields whose last manual edit was subsequently overridden by a non-manual
 * (assessment) edit — i.e. unresolved conflicts. Used by discovery submit.
 */
export function findOverriddenManualEdits(
  history: IRevisionHistory,
): { dbIdentifier: string; fieldKey: string }[] {
  return scanFieldEditStates(history)
    .filter((s) => s.lastManualIdx >= 0 && s.lastNonManualIdx > s.lastManualIdx)
    .map(({ dbIdentifier, fieldKey }) => ({ dbIdentifier, fieldKey }));
}

/**
 * Fields whose most-recent edit is manual — i.e. the value currently in the
 * record is an active manual override that a re-assessment should treat as a
 * fixed input. Returns a map from `dbIdentifier` to the set of overridden field
 * keys.
 */
export function findActiveManualOverrides(
  history: IRevisionHistory,
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const state of scanFieldEditStates(history)) {
    if (
      state.lastManualIdx >= 0 &&
      state.lastManualIdx > state.lastNonManualIdx
    ) {
      let set = result.get(state.dbIdentifier);
      if (!set) {
        set = new Set<string>();
        result.set(state.dbIdentifier, set);
      }
      set.add(state.fieldKey);
    }
  }
  return result;
}

/**
 * Build a `RecommendationOverrides` object for a single record from the set of
 * field keys that are actively, manually overridden. Only recognised
 * recommendation *lever* keys are included; the value of each override is read
 * directly from the record (the manual edit already persisted it there).
 *
 * Returns `undefined` when the record has no recognised overrides, so callers
 * can cheaply skip override handling on the common (first-pass) path.
 */
export function buildRecommendationOverrides(
  record: IInventoryRecord,
  overriddenKeys: Set<string> | undefined,
): RecommendationOverrides | undefined {
  if (!overriddenKeys || overriddenKeys.size === 0) return undefined;

  const overrides: RecommendationOverrides = {};
  let hasOverride = false;
  for (const fieldKey of overriddenKeys) {
    const overrideKey = RECOMMENDATION_OVERRIDE_KEYS[fieldKey];
    if (!overrideKey) continue; // not a lever field — ignore
    const value = (record as Record<string, unknown>)[fieldKey];
    if (value === undefined || value === null) continue;
    // `recTargetPlatform` used to carry the license model too (`rds-li`,
    // `rds-byom`, …). Normalize so a value typed against the old vocabulary —
    // whether hand-edited now or persisted by an earlier assessment — still
    // produces a valid platform, and contributes its license model unless
    // `recLicenseModel` was overridden explicitly as well.
    // `recLicenseModel` is free text in the record, so a hand-edited near-miss
    // ('BYOM', 'li ', 'License Included') must not become an override: the
    // pricing layer would otherwise size and cost against the wrong SKU.
    // Dropping it leaves the engine to recompute the license model, which is
    // the same outcome as never having overridden it.
    if (overrideKey === 'licenseModel') {
      if (!isRdsLicenseModel(value)) continue;
      overrides.licenseModel = value;
      hasOverride = true;
      continue;
    }
    if (overrideKey === 'targetPlatform') {
      // Every rejection here has to `continue`, not fall out of the branch.
      // The type check used to sit in the condition above, so a non-string
      // value (a number, boolean or object from a malformed or hand-edited
      // record) skipped normalization and reached the generic assignment at the
      // end of the loop — writing an unvalidated value straight into
      // `overrides.targetPlatform` and handing a non-`RdsPlatform` to the
      // engine and pricing layers. That is the opposite of what the
      // "unrecognised platform" guard below exists to do.
      if (typeof value !== 'string') continue;
      const normalized = normalizeTargetPlatform(value);
      if (!normalized) continue; // unrecognised platform — ignore the override
      overrides.targetPlatform = normalized.target;
      // Only a *valid* license override should suppress the license model a
      // legacy combined value implies. Keying off mere presence meant an
      // invalid hand-edited `recLicenseModel` (dropped above) also discarded
      // the implied model, leaving e.g. `rds-byom` as RDS Custom with no
      // license model for the engine to recompute — and nothing to stop it
      // pairing RDS Custom with License Included.
      const hasValidLicenseOverride =
        overriddenKeys.has('recLicenseModel') &&
        isRdsLicenseModel((record as Record<string, unknown>).recLicenseModel);
      if (value !== normalized.target && !hasValidLicenseOverride) {
        overrides.licenseModel = normalized.licenseModel;
      }
      hasOverride = true;
      continue;
    }
    (overrides as Record<string, unknown>)[overrideKey] = value;
    hasOverride = true;
  }

  return hasOverride ? overrides : undefined;
}
