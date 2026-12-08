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
 * - **The license model is engine-specific.** `normalizeTargetPlatform` is
 *   engine-agnostic by design (its own docs say callers must narrow the
 *   result), so a legacy `rds-custom` reports License Included — true for SQL
 *   Server, but RDS Custom for Oracle is BYOL-only. Equally, BYOM exists only
 *   for SQL Server and BYOL only for the others, and EC2 is self-managed under
 *   a customer-provided license whatever the record says.
 *
 * Everything is resolved with the engine's own helpers and the same engine
 * rules the assessment applies, so the label matches what sizing, pricing and
 * IaC generation actually used for that record — a label that disagrees with
 * the cost column beside it is worse than no label.
 */
import type {
  RdsLicenseModel,
  RdsPlatform,
} from '@mat/engine-database-api/dist/schema/inventory.js';
import {
  isRdsLicenseModel,
  narrowLicenseModelForEngine,
  normalizeTargetPlatform,
} from '@mat/engine-database-api/dist/schema/inventory.js';

/** The record fields this module reads. */
export interface RecommendationTarget {
  sourceEngine?: string;
  recTargetPlatform?: string;
  recLicenseModel?: string;
}

/**
 * Service names for the platforms, as AWS writes them.
 *
 * The slugs are storage and API vocabulary; a recommendation is something a
 * reader has to act on, so the UI names the service rather than showing
 * `rds-custom`.
 */
export const PLATFORM_LABELS: Record<RdsPlatform, string> = {
  rds: 'RDS',
  'rds-custom': 'RDS Custom',
  ec2: 'EC2',
};

/**
 * License-model names, matching the strings the generated README uses
 * (`licenseModelLabel` in `generate-iac`) so a record reads the same in the UI
 * and in the artefacts generated from it.
 */
export const LICENSE_MODEL_LABELS: Record<RdsLicenseModel, string> = {
  li: 'License Included',
  byom: 'Bring Your Own Media',
  byol: 'Bring Your Own License',
};

/** `"<Platform> (<License model>)"`, from the already-normalized pair. */
export function targetLabelFor(
  platform: RdsPlatform,
  licenseModel: RdsLicenseModel,
): string {
  return `${PLATFORM_LABELS[platform]} (${LICENSE_MODEL_LABELS[licenseModel]})`;
}

/**
 * `"<Platform> (<License model>)"` for a recommended target, e.g.
 * `RDS (Bring Your Own Media)`.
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

  const recorded = isRdsLicenseModel(record.recLicenseModel)
    ? record.recLicenseModel
    : normalized.licenseModel;
  // The engine's own rule, shared with the calculator estimate and the
  // assessment so the label cannot narrow differently from the price.
  const licenseModel = narrowLicenseModelForEngine(
    record.sourceEngine,
    normalized.target,
    recorded,
  );

  return targetLabelFor(normalized.target, licenseModel);
}

/**
 * Whether the record's `recTargetPlatform` is a platform the engine knows.
 *
 * `recommendationTargetLabel` passes an unrecognised value through unchanged,
 * which keeps it visible but makes it indistinguishable from a normalized
 * label. Consumers that render into a set of known categories — a coloured
 * chart slice, a table column beside normalized rows — use this to treat it as
 * what it is: a value nobody has accounted for.
 */
export function isRecognisedRecommendationTarget(
  record: RecommendationTarget,
): boolean {
  return (
    !!record.recTargetPlatform &&
    normalizeTargetPlatform(record.recTargetPlatform) !== undefined
  );
}
