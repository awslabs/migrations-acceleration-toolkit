/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * How a recommendation's target is labelled in the UI.
 *
 * `recTargetPlatform` and `recLicenseModel` are two fields, and both need
 * interpreting before they can be shown:
 *
 * - **Legacy combined platform values.** Records assessed before the
 *   platform/license split still hold `rds-li`, `rds-byol`, `rds-byom` or
 *   `rds-custom`, each of which encodes a license model. Rendering them raw put
 *   the same recommendation into two different buckets (`rds-li` alongside
 *   `rds (li)`) and, when an override supplied a license model as well, produced
 *   self-contradictory labels like `rds-li (byom)`.
 * - **`recLicenseModel` is free text** in the record, so a cleared edit leaves
 *   an empty string and a hand-edit can leave `LI` or `BYOM`. Neither should
 *   become its own category.
 *
 * Both are resolved with the engine's own helpers, so the label always matches
 * what sizing, pricing and IaC generation actually used for that record.
 */
import {
  isRdsLicenseModel,
  normalizeTargetPlatform,
} from '@mat/engine-database-api/dist/schema/inventory.js';

/** The record fields this module reads. */
export interface RecommendationTarget {
  recTargetPlatform?: string;
  recLicenseModel?: string;
}

/**
 * `"<platform> (<license model>)"` for a recommended target, e.g. `rds (byom)`.
 *
 * Returns `undefined` when there is no recommendation to label. An
 * unrecognised platform is passed through unchanged rather than dropped or
 * guessed at, so an unexpected value stays visible to whoever has to explain
 * it — but it is never decorated with a license model it cannot be paired with.
 */
export function recommendationTargetLabel(
  record: RecommendationTarget,
): string | undefined {
  const raw = record.recTargetPlatform;
  if (!raw) return undefined;

  const normalized = normalizeTargetPlatform(raw);
  if (!normalized) return raw;

  const licenseModel = isRdsLicenseModel(record.recLicenseModel)
    ? record.recLicenseModel
    : normalized.licenseModel;

  return `${normalized.target} (${licenseModel})`;
}
