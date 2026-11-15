/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DescribeSavingsPlansOfferingRatesCommand,
  SavingsplansClient,
  type SavingsPlanOfferingRate,
} from '@aws-sdk/client-savingsplans';

/**
 * Amazon RDS Database Savings Plans rates, fetched from the AWS Savings Plans
 * API (`DescribeSavingsPlansOfferingRates`) and cached per region so the rest
 * of the assessment can query them locally.
 *
 * Unlike the On-Demand / Reserved data in `pricing-client.ts` — which comes
 * from the *public, unauthenticated* `pricing.<region>.amazonaws.com` bulk JSON
 * — the Savings Plans offering rates are only available through a **signed**
 * API call (`savingsplans:DescribeSavingsPlansOfferingRates`) against the
 * global `savingsplans` endpoint (hosted in `us-east-1`). The rates themselves
 * are per-target-region and are narrowed via the `region` filter.
 *
 * Scope of what we cache: `savingsPlanTypes: ['Database']`, `products: ['RDS']`,
 * `serviceCodes: ['AmazonRDS']`. Database Savings Plans are offered on a 1-year
 * term with No Upfront payment only, so that is the single offering shape
 * returned.
 *
 * NOTE (SQL Server): a Database Savings Plan applies to the *instance price*
 * only. For RDS for SQL Server the Windows Server and SQL Server licensing
 * charges are billed separately at on-demand rates and are NOT covered by the
 * plan — mirror the unbundled-license handling in `rds-client.ts` when applying
 * these rates to a SQL Server estimate.
 */

/** The AWS region hosting the global `savingsplans` control-plane endpoint. */
const SAVINGS_PLANS_GLOBAL_REGION = 'us-east-1';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // cache for 1 day, matching pricing-client

/**
 * A single, normalised RDS Database Savings Plan rate for one usage type in a
 * region. `rateHourlyUSD` is the discounted Savings Plan rate that replaces the
 * On-Demand instance rate for the committed usage (compute/instance price only
 * — see the SQL Server note above).
 */
export interface RdsSavingsPlanRate {
  /** Usage type string from the billing report (e.g. `InstanceUsage:db.r7i.2xl`). */
  usageType: string;
  /**
   * The usage category — the prefix of `usageType` before the first `:`
   * (e.g. `InstanceUsage`, `MirrorUsage`, `Multi-AZUsage`). This distinguishes
   * the Single-AZ per-instance compute rate (`InstanceUsage`) from the Multi-AZ
   * mirror/standby rows, which is essential because the caller applies its own
   * deployment multiplier and must not double-count.
   */
  usageCategory: string;
  /** Billing operation string (engine/deployment discriminator). */
  operation: string;
  /**
   * Database engine the rate applies to, from the `productDescription`
   * property (e.g. `SQL Server`, `Oracle`, `MySQL`). The SAME instance class is
   * offered under multiple engines at different rates, so a lookup MUST match on
   * engine as well as instance type.
   */
  engine?: string;
  /** Instance type parsed from the rate `properties` (e.g. `db.r7i.2xlarge`), if present. */
  instanceType?: string;
  /** Instance family parsed from the rate `properties` (e.g. `r7i`), if present. */
  instanceFamily?: string;
  /** Region parsed from the rate `properties` (should equal the queried region). */
  region?: string;
  /** The discounted Savings Plan rate, in USD, for one `rateUnit`. */
  rateHourlyUSD: number;
  /** The unit the rate is expressed in (e.g. `Hrs`). */
  rateUnit: string;
  /** Savings Plan term length in seconds (Database SP = 1yr = 31,536,000s). */
  durationSeconds?: number;
  /** Payment option (Database SP = `No Upfront`). */
  paymentOption?: string;
  /** The offering id the rate belongs to. */
  offeringId?: string;
}

/**
 * The reason the Savings Plan dataset could not be loaded for a region. Captured
 * (instead of silently swallowed) so the assessment trail can distinguish a
 * failed/denied API call from a region that genuinely publishes no rate for an
 * instance. The most common cause is a missing
 * `savingsplans:DescribeSavingsPlansOfferingRates` IAM permission, which the API
 * returns as an `AccessDeniedException`.
 */
export interface SavingsPlanLoadError {
  /** The error name/code (e.g. `AccessDeniedException`). */
  name: string;
  /** The human-readable error message. */
  message: string;
}

interface CachedSavingsPlanData {
  /** All RDS Database SP rates for the region, keyed by usageType + operation. */
  data: Map<string, RdsSavingsPlanRate>;
  fetchedAt: number;
  /**
   * Set when the `DescribeSavingsPlansOfferingRates` call failed for this
   * region (so `data` is empty not because no rates exist, but because the
   * lookup could not be performed). Undefined on a successful load.
   */
  loadError?: SavingsPlanLoadError;
}

/**
 * Per-region cache of RDS Database Savings Plan rates. Keyed by the *target*
 * region (the region the workload runs in), not by the global endpoint region.
 */
const savingsPlanData = new Map<string, CachedSavingsPlanData>();

/**
 * A single client for the global `savingsplans` endpoint, created lazily so
 * importing this module has no side effects (and so tests can run without
 * credentials as long as they don't call the loader).
 */
let sharedClient: SavingsplansClient | undefined;
function getClient(): SavingsplansClient {
  sharedClient ??= new SavingsplansClient({
    region: SAVINGS_PLANS_GLOBAL_REGION,
  });
  return sharedClient;
}

/**
 * Build the composite cache key for a rate. The SAME instance class is offered
 * under multiple engines (SQL Server, Oracle, MySQL, …) and under different
 * usage categories (`InstanceUsage` vs the Multi-AZ `MirrorUsage`/`Multi-AZUsage`
 * rows) at different rates, so the key must combine engine + instance type +
 * usage category to be unique and to avoid returning another engine's rate.
 */
function buildSavingsPlanKey(
  engine: string,
  instanceType: string,
  usageCategory: string,
): string {
  return `${engine}|${instanceType}|${usageCategory}`;
}

/**
 * Split a usageType into its normalised category, stripping any regional
 * billing prefix.
 *
 * The category is the part before the first `:` (e.g. `InstanceUsage` in
 * `InstanceUsage:db.r7i.2xl`). Outside us-east-1 the AWS API prepends a regional
 * usage-type code — `APS2-InstanceUsage:…` (ap-southeast-2), `EUW1-…` (eu-west-1),
 * etc. — while us-east-1 carries the bare form. We strip that `^[A-Z0-9]+-`
 * prefix so the category is region-agnostic (`InstanceUsage`, `Multi-AZUsage`,
 * `MirrorUsage`) and the lookup key matches in every region. Without this the
 * hard-coded `InstanceUsage` lookup only ever matched us-east-1 and the Savings
 * Plan was silently dropped everywhere else.
 */
function usageCategoryOf(usageType: string): string {
  const idx = usageType.indexOf(':');
  const category = idx === -1 ? usageType : usageType.slice(0, idx);
  // Strip a leading regional code (e.g. `APS2-`, `EUW1-`, `USE2-`); us-east-1
  // has none. A region code is all uppercase/digits followed by `-`. The bare
  // categories (`InstanceUsage`, `MirrorUsage`, `Multi-AZUsage`, …) all start
  // with a capital then a LOWERCASE letter, so `^[A-Z0-9]+-` can only match a
  // region code — never part of a real category (e.g. `Multi-` fails because
  // `[A-Z0-9]+` stops at `M` and the next char `u` is not `-`).
  return category.replace(/^[A-Z0-9]+-/, '');
}

/**
 * Normalise one raw `SavingsPlanOfferingRate` from the API into our compact
 * `RdsSavingsPlanRate`, pulling the engine + instance identifiers out of the
 * untyped `properties` array. Returns undefined for rates that lack a numeric
 * rate or usage type (nothing we can key or price against).
 */
function normaliseRate(
  raw: SavingsPlanOfferingRate,
): RdsSavingsPlanRate | undefined {
  const usageType = raw.usageType;
  const rateStr = raw.rate;
  if (!usageType || rateStr === undefined) return undefined;

  const rateHourlyUSD = parseFloat(rateStr);
  if (Number.isNaN(rateHourlyUSD)) return undefined;

  const props = new Map<string, string>();
  for (const p of raw.properties ?? []) {
    if (p.name && p.value !== undefined) props.set(p.name, p.value);
  }

  return {
    usageType,
    usageCategory: usageCategoryOf(usageType),
    operation: raw.operation ?? '',
    engine: props.get('productDescription'),
    instanceType: props.get('instanceType'),
    instanceFamily: props.get('instanceFamily'),
    region: props.get('region'),
    rateHourlyUSD,
    rateUnit: raw.unit ?? 'Hrs',
    durationSeconds: raw.savingsPlanOffering?.durationSeconds,
    paymentOption: raw.savingsPlanOffering?.paymentOption,
    offeringId: raw.savingsPlanOffering?.offeringId,
  };
}

/**
 * Lazily fetch and cache all RDS Database Savings Plan rates for a region.
 *
 * The API is paginated (up to 1000 results per page), so this loops on
 * `nextToken` until every page is retrieved. Network / auth / parse failures
 * are swallowed and an empty map is cached, so an unavailable Savings Plans API
 * degrades gracefully to "no SP rate" (the caller falls back to On-Demand / RI)
 * rather than failing the whole assessment — matching `loadOcpuLicenseDataset`.
 */
async function loadSavingsPlanDataset(region: string): Promise<void> {
  const cached = savingsPlanData.get(region);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return;

  const data = new Map<string, RdsSavingsPlanRate>();
  let loadError: SavingsPlanLoadError | undefined;
  try {
    const client = getClient();
    let nextToken: string | undefined;
    do {
      const response = await client.send(
        new DescribeSavingsPlansOfferingRatesCommand({
          savingsPlanTypes: ['Database'],
          savingsPlanPaymentOptions: ['No Upfront'],
          products: ['RDS'],
          serviceCodes: ['AmazonRDS'],
          filters: [{ name: 'region', values: [region] }],
          maxResults: 1000,
          nextToken,
        }),
      );

      for (const raw of response.searchResults ?? []) {
        const rate = normaliseRate(raw);
        if (!rate || !rate.engine || !rate.instanceType) continue;
        data.set(
          buildSavingsPlanKey(
            rate.engine,
            rate.instanceType,
            rate.usageCategory,
          ),
          rate,
        );
      }

      nextToken = response.nextToken;
    } while (nextToken);
  } catch (error) {
    // Capture the failure (instead of swallowing it) so the assessment trail
    // can surface a denied/failed API call distinctly from "no rate published".
    // A missing `savingsplans:DescribeSavingsPlansOfferingRates` IAM permission
    // shows up here as an AccessDeniedException.
    loadError = {
      name: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message : String(error),
    };
    console.log(
      `Failed to load RDS Database Savings Plan rates for ${region}:`,
      error,
    );
    // Fall through: cache the (possibly partial) map so a transient failure
    // does not hammer the API on every lookup within the TTL window.
  }

  savingsPlanData.set(region, { data, fetchedAt: Date.now(), loadError });
}

/**
 * Get the full RDS Database Savings Plan rate map for a region, keyed by
 * `${engine}|${instanceType}|${usageCategory}`. Loads (and caches) it on first
 * use.
 */
export async function getSavingsPlanMap(
  region: string,
): Promise<Map<string, RdsSavingsPlanRate>> {
  await loadSavingsPlanDataset(region);
  return savingsPlanData.get(region)?.data ?? new Map();
}

/**
 * Get the load error (if any) from the last attempt to fetch the Savings Plan
 * dataset for a region. Loads (and caches) the dataset on first use, so this can
 * be called on its own. Returns undefined when the dataset loaded successfully
 * (whether or not it contained a rate for any particular instance).
 *
 * Callers use this to tell a genuine "no Savings Plan published for this
 * instance" apart from "the Savings Plans API could not be queried" (most often
 * a missing `savingsplans:DescribeSavingsPlansOfferingRates` IAM permission).
 */
export async function getSavingsPlanLoadError(
  region: string,
): Promise<SavingsPlanLoadError | undefined> {
  await loadSavingsPlanDataset(region);
  return savingsPlanData.get(region)?.loadError;
}

/**
 * Map a pricing-dataset `databaseEngine` value to the Savings Plans
 * `productDescription` value. Both use `'SQL Server'` and `'Oracle'`, so this
 * is currently an identity pass-through — kept as a seam so the two vocabularies
 * can diverge (e.g. Aurora variants) without touching call sites.
 */
function toSavingsPlanEngine(databaseEngine: string): string {
  return databaseEngine;
}

/**
 * Look up the RDS Database Savings Plan rate for a specific engine + instance
 * type in a region.
 *
 * The engine is REQUIRED: the same instance class (e.g. `db.r7i.2xlarge`) is
 * offered under multiple engines (SQL Server, Oracle, MySQL, …) at different
 * rates, so matching on instance type alone would return an arbitrary — and
 * possibly wrong-engine — rate.
 *
 * Only the Single-AZ per-instance compute rate (`InstanceUsage`) is returned:
 * the Multi-AZ mirror/standby rows (`MirrorUsage` / `Multi-AZUsage`) are skipped
 * here because the caller (`getInstancePricing`) applies its own Multi-AZ
 * multiplier to the Single-AZ rate, exactly as it does for On-Demand / RI.
 * Returning a Multi-AZ row would double-count the standby.
 *
 * @param region - AWS region code (e.g. `us-east-1`).
 * @param databaseEngine - Engine as used in the pricing dataset
 *   (`'SQL Server'` or `'Oracle'`).
 * @param instanceType - RDS instance class (e.g. `db.r7i.2xlarge`).
 * @returns The matching Single-AZ rate, or undefined when no SP rate is
 *   published/available for that engine + instance (caller falls back to
 *   On-Demand / RI).
 */
export async function getSavingsPlanRateForInstance(
  region: string,
  databaseEngine: string,
  instanceType: string,
): Promise<RdsSavingsPlanRate | undefined> {
  const map = await getSavingsPlanMap(region);
  return map.get(
    buildSavingsPlanKey(
      toSavingsPlanEngine(databaseEngine),
      instanceType,
      'InstanceUsage',
    ),
  );
}

/**
 * Clear the cached Savings Plan data. Exported for tests so a stubbed client's
 * results are not leaked across cases.
 */
export function clearSavingsPlanCache(): void {
  savingsPlanData.clear();
  sharedClient = undefined;
}
