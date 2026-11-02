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
import {
  isRdsLicenseModel,
  normalizeTargetPlatform,
} from '@mat/engine-database-api/dist/schema/inventory.js';

/** The record fields this module reads. */
export interface RecommendationTarget {
  sourceEngine?: string;
  recTargetPlatform?: string;
  recLicenseModel?: string;
}

/**
 * Narrow a license model to one the engine offers on that platform — the
 * engine-specific step `normalizeTargetPlatform` explicitly leaves to callers,
 * and the same narrowing `resolveOracleLicenseModel` /
 * `resolveSqlServerLicenseModel` apply during assessment.
 *
 * Reached for a record whose stored license model predates those clamps (a
 * pre-split record has no `recLicenseModel` at all) or was hand-edited after
 * them, which is exactly when the label would otherwise contradict the costs
 * already computed for it. A record with no recognisable `sourceEngine` is left
 * alone — there is nothing to narrow *towards*.
 */
function narrowForEngine(
  sourceEngine: string | undefined,
  platform: 'rds' | 'rds-custom' | 'ec2',
  licenseModel: 'li' | 'byom' | 'byol',
): 'li' | 'byom' | 'byol' {
  // Narrowing is an engine-specific correction, so an unknown engine is no
  // basis for one: show what the record holds rather than imposing one engine's
  // rules on a record that may belong to the other.
  if (sourceEngine !== 'sqlserver' && sourceEngine !== 'oracle') {
    return licenseModel;
  }
  const isSqlServer = sourceEngine === 'sqlserver';

  // EC2 is self-managed: the license is always customer-provided.
  if (platform === 'ec2') return isSqlServer ? 'byom' : 'byol';

  if (isSqlServer) {
    // SQL Server has no BYOL; its bring-your-own model is BYOM. License
    // Included is valid on both regular RDS and RDS Custom.
    return licenseModel === 'byol' ? 'byom' : licenseModel;
  }

  // BYOM is SQL Server-only, and Oracle offers License Included on regular
  // RDS alone (RDS Custom for Oracle is BYOL-only).
  if (licenseModel === 'byom') return 'byol';
  if (licenseModel === 'li' && platform !== 'rds') return 'byol';
  return licenseModel;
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

  const recorded = isRdsLicenseModel(record.recLicenseModel)
    ? record.recLicenseModel
    : normalized.licenseModel;
  const licenseModel = narrowForEngine(
    record.sourceEngine,
    normalized.target,
    recorded,
  );

  return `${normalized.target} (${licenseModel})`;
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
