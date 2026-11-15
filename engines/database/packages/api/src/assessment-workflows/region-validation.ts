/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ec2 from '@aws-sdk/client-ec2';

/**
 * Up-front validation of the `targetAWSRegion` values in an inventory before
 * the per-record assessment runs.
 *
 * The inventory's `targetAWSRegion` is a free-text spreadsheet column, so it
 * can be a typo ("us-east-11") or a real region the account has not opted into
 * (opt-in regions such as `ap-east-2` are disabled by default). Both cases
 * make every downstream RDS/EC2/Pricing SDK call to that region fail with an
 * opaque error (e.g. `InvalidClientTokenId`), which previously collapsed into
 * a generic `UNKNOWN_ERROR` carrying the raw AWS string.
 *
 * We validate authoritatively via `ec2:DescribeRegions`, which returns every
 * region and its opt-in status, letting us distinguish "not a real region"
 * from "real but not enabled" before the assessment loop runs.
 */

/**
 * Error codes surfaced for region problems. The `TARGET_SELECTION_` prefix
 * groups these with other target-selection failures the user resolves by
 * editing the record; the assessment BPMN reviews every failed row in a single
 * task regardless of error code, so the remedy (pick a usable region) surfaces
 * there like any other failure.
 */
export const REGION_VALIDATION_ERRORS = {
  /** Region name is not a real AWS region (typo / unknown). */
  REGION_INVALID: 'TARGET_SELECTION_REGION_INVALID',
  /** Region is real but the account has not opted into it. */
  REGION_NOT_ENABLED: 'TARGET_SELECTION_REGION_NOT_ENABLED',
} as const;

export type RegionValidationErrorCode =
  (typeof REGION_VALIDATION_ERRORS)[keyof typeof REGION_VALIDATION_ERRORS];

export interface RegionValidationError {
  code: RegionValidationErrorCode;
  message: string;
}

/**
 * Region used to make the `DescribeRegions` call itself. It must be a region
 * the account can always reach regardless of which target region is being
 * validated, so we use `us-east-1` — the same baseline the pricing dataset
 * already assumes is reachable. Pointing this at the target region would defeat
 * the purpose: opt-in regions reject the call before we can read their status.
 */
const VALIDATION_REGION = 'us-east-1';

/**
 * Opt-in statuses reported by `DescribeRegions`. A region is usable when it is
 * either always-on (`opt-in-not-required`) or the account has opted in.
 */
const USABLE_OPT_IN_STATUSES = new Set(['opt-in-not-required', 'opted-in']);

/**
 * A single region as reported by `DescribeRegions`, in the shape the region
 * dropdown consumes: the region code, whether it is usable by this account,
 * and the raw opt-in status so the UI can annotate not-yet-enabled opt-in
 * regions.
 */
export interface RegionStatus {
  /** Region code, e.g. `us-east-1`. */
  region: string;
  /** True when the account can use the region (always-on or opted-in). */
  usable: boolean;
  /** Raw opt-in status: `opt-in-not-required` | `opted-in` | `not-opted-in`. */
  optInStatus: string;
}

/** How long the `DescribeRegions` result is cached (region set changes rarely). */
const REGION_STATUS_TTL_MS = 60 * 60 * 1000; // 1 hour
let regionStatusCache: { statuses: RegionStatus[]; fetchedAt: number } | null =
  null;
let regionStatusInFlight: Promise<RegionStatus[]> | null = null;

/** Clear the cached region statuses. Exported for test isolation only. */
export function __resetRegionStatusCacheForTests(): void {
  regionStatusCache = null;
  regionStatusInFlight = null;
}

/**
 * Query `ec2:DescribeRegions` (with `AllRegions: true`) and return every
 * region with its usability and opt-in status. Cached for an hour and
 * deduplicated so concurrent callers share one request.
 */
export async function listRegionStatuses(): Promise<RegionStatus[]> {
  if (
    regionStatusCache &&
    Date.now() - regionStatusCache.fetchedAt < REGION_STATUS_TTL_MS
  ) {
    return regionStatusCache.statuses;
  }
  if (regionStatusInFlight) return regionStatusInFlight;

  const inFlight = (async () => {
    const client = new ec2.EC2Client({ region: VALIDATION_REGION });
    const response = await client.send(
      new ec2.DescribeRegionsCommand({ AllRegions: true }),
    );

    const statuses: RegionStatus[] = [];
    for (const region of response.Regions ?? []) {
      if (!region.RegionName) continue;
      const optInStatus = region.OptInStatus ?? '';
      statuses.push({
        region: region.RegionName,
        usable: USABLE_OPT_IN_STATUSES.has(optInStatus),
        optInStatus,
      });
    }
    statuses.sort((a, b) => a.region.localeCompare(b.region));
    regionStatusCache = { statuses, fetchedAt: Date.now() };
    return statuses;
  })();

  // Clear the in-flight ref the moment the fetch settles (not in the awaiter's
  // finally), so a failed fetch never leaves a rejected promise that a later
  // concurrent caller could await instead of retrying. The cleanup chain is
  // detached, so swallow its rejection to avoid an unhandled-rejection warning;
  // callers awaiting `inFlight` still receive the original rejection.
  regionStatusInFlight = inFlight;
  void inFlight
    .catch(() => undefined)
    .finally(() => {
      if (regionStatusInFlight === inFlight) regionStatusInFlight = null;
    });

  return inFlight;
}

/**
 * Query `ec2:DescribeRegions` once and return a map of region name to whether
 * it is usable (enabled) by this account. Includes opt-in regions that have
 * not been enabled (with `AllRegions: true`) so we can tell them apart from
 * regions that do not exist at all.
 */
async function fetchRegionStatuses(): Promise<Map<string, boolean>> {
  const statuses = await listRegionStatuses();
  const map = new Map<string, boolean>();
  for (const status of statuses) {
    map.set(status.region, status.usable);
  }
  return map;
}

/**
 * Validate a set of target regions up front. Makes a single `DescribeRegions`
 * call and classifies each distinct region.
 *
 * @param regions - the `targetAWSRegion` values to validate (duplicates and
 *                  empty values are ignored)
 * @returns a map from region name to its validation error, for every region
 *          that is invalid or not enabled. Regions that are usable are absent
 *          from the map.
 */
export async function validateRegions(
  regions: Iterable<string | undefined | null>,
): Promise<Map<string, RegionValidationError>> {
  const distinct = new Set<string>();
  for (const region of regions) {
    if (region) distinct.add(region);
  }

  const errors = new Map<string, RegionValidationError>();
  if (distinct.size === 0) return errors;

  const statuses = await fetchRegionStatuses();

  for (const region of distinct) {
    if (!statuses.has(region)) {
      errors.set(region, {
        code: REGION_VALIDATION_ERRORS.REGION_INVALID,
        message:
          `Target region "${region}" is not a valid AWS region. Check for a ` +
          `typo and set the database's target region to a valid region code ` +
          `(e.g. "us-east-1"), then re-assess.`,
      });
    } else if (!statuses.get(region)) {
      errors.set(region, {
        code: REGION_VALIDATION_ERRORS.REGION_NOT_ENABLED,
        message:
          `Target region "${region}" is not enabled for this AWS account, so ` +
          `its pricing and instance data cannot be retrieved. Enable the ` +
          `region in the AWS console (opt-in regions such as ap-east-2 are ` +
          `disabled by default) or change the database's target region, then ` +
          `re-assess.`,
      });
    }
  }

  return errors;
}
