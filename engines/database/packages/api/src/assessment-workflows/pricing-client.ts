/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { RdsStoragePricing } from './types';
import type { StorageType } from './types';

type LicenseModel =
  | 'Bring your own license'
  | 'Bring your own media'
  | 'License included'
  | 'Marketplace'
  | 'NA'
  | 'No license required';

export interface RdsInstancePrice {
  sku: string;
  instanceType: string;
  region: string;
  databaseEngine: string;
  databaseEdition?: string;
  licenseModel: LicenseModel;
  deploymentOption: 'Single-AZ' | 'Multi-AZ';
  /**
   * The `deploymentModel` product attribute. `'Custom'` marks an RDS Custom
   * SKU (RDS Custom for SQL Server / Oracle); regular RDS SKUs omit the
   * attribute (stored here as `undefined`). RDS Custom SKUs carry a distinct,
   * materially different price and always report `licenseModel: 'NA'`, so they
   * must be selected by `deploymentModel` + `engineMediaType` rather than by
   * `licenseModel`.
   */
  deploymentModel?: string;
  /**
   * The `engineMediaType` product attribute, only present on RDS Custom SKUs:
   * `'AWS-provided'` (License Included — SQL Server/OS license bundled into the
   * instance hour) or `'Customer-provided'` (Bring Your Own Media / License
   * Mobility — compute + RDS Custom support only). Selects which of the two
   * RDS Custom license models a price row represents.
   */
  engineMediaType?: string;
  /**
   * The `usagetype` product attribute, e.g. `InstanceUsage:db.r7i.2xl` or
   * `UnusedBox:db.r7i.2xl`.
   *
   * AWS publishes an `UnusedBox:*` row alongside the `InstanceUsage:*` one for
   * most classes: the rate charged for *unused* reserved/committed capacity,
   * never for a running instance. It carries the same hourly price but NOT the
   * `unbundledLicensing` attribute, so picking it silently drops the separately
   * billed SQL Server license and the Savings Plan scenario. Kept here so the
   * price-row selection can prefer the running-instance row — see
   * `isUnusedCapacityPrice` in `rds-client.ts`.
   */
  usagetype?: string;
  /**
   * Whether the instance price is "unbundled" — i.e. the hourly rate covers
   * compute ONLY and the OS / SQL Server license is billed separately via the
   * `AmazonRDSOCPULicenseFees` service. Newer-generation families
   * (M7i/R7i/M8i/R8i, the AMD R8a/M8a, the RDS-only X2m, …) are unbundled;
   * older families bundle the license into the instance hour. This is read
   * straight from the pricing attribute rather than inferred from the family
   * name, because the unbundled set spans Intel, AMD and RDS-only families.
   * See `getOcpuLicenseRates`.
   */
  unbundledLicensing?: boolean;
  vcpu?: number;
  memoryGiB?: number;
  onDemandHourlyUSD?: number;
  reserved: {
    leaseContractLength: string;
    purchaseOption: string;
    offeringClass: string;
    hourlyUSD: number;
    upfrontUSD: number;
    effectiveHourlyUSD: number;
  }[];
}

/**
 * Per-vCPU-hour license rates for an unbundled RDS instance, sourced from the
 * `AmazonRDSOCPULicenseFees` ("Optimized License") pricing dataset.
 *
 * For unbundled SQL Server instances the AWS console shows the all-in price as
 * three line items: the compute instance price plus a separate "Windows
 * License Price" and "SQL Server License Price", each charged per vCPU-hour.
 */
export interface OcpuLicenseRates {
  /** Windows OS license rate in USD per vCPU-hour. */
  windowsPerVCpuHourUSD?: number;
  /** SQL Server license rate in USD per vCPU-hour. */
  sqlServerPerVCpuHourUSD?: number;
}

/**
 * A single `AmazonRDSOCPULicenseFees` entry, keyed by `${licenseType}|${databaseEdition}`.
 */
interface OcpuLicensePriceEntry {
  licenseType: 'Windows' | 'SQLServer';
  databaseEdition: string;
  /** USD per vCPU-hour. */
  perVCpuHourUSD: number;
}

/**
 * Storage pricing entry extracted from the AWS pricing dataset.
 * Keyed by a composite of storageType + databaseEngine + deploymentOption.
 */
interface RdsStoragePriceEntry {
  sku: string;
  region: string;
  databaseEngine: string;
  deploymentOption: string;
  /** USD per GB-month (from "Database Storage" product family) */
  storagePerGBMonth?: number;
  /** USD per IOPS-month (from "Provisioned IOPS" product family) */
  iopsPerIOPSMonth?: number;
  /** USD per MiBps-month (from "Provisioned Throughput" product family, gp3 only) */
  throughputPerMiBpsMonth?: number;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // cache for 1 day
const rdsPricingData = new Map<
  string,
  {
    data: Map<string, RdsInstancePrice>;
    storageData: Map<string, RdsStoragePriceEntry>;
    fetchedAt: number;
  }
>();

/**
 * Cache for the `AmazonRDSOCPULicenseFees` dataset, keyed by region. Keyed
 * separately from the main RDS dataset because it is a distinct (and much
 * smaller) pricing offer file.
 */
const ocpuLicenseData = new Map<
  string,
  {
    data: Map<string, OcpuLicensePriceEntry>;
    fetchedAt: number;
  }
>();

/**
 * In-flight dataset fetches, keyed by region. During a mass assessment dozens
 * of records warm the pricing cache at once; without dedup they would each
 * download the (large) pricing JSON. Sharing the in-flight Promise collapses
 * those into one request.
 */
const rdsPricingInFlight = new Map<string, Promise<void>>();
const ocpuLicenseInFlight = new Map<string, Promise<void>>();

async function loadPricingDataset(region: string): Promise<void> {
  const cached = rdsPricingData.get(region);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return;

  const existing = rdsPricingInFlight.get(region);
  if (existing) return existing;

  const promise = (async () => {
    const response = await fetch(
      `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current/${region}/index.json`, // pricing dataset is always in us-east-1
    ).then((r) => r.json());

    rdsPricingData.set(region, {
      data: buildInstancePriceMap(response),
      storageData: buildStoragePriceMap(response),
      fetchedAt: Date.now(),
    });
  })();

  // Clear the in-flight ref the moment the fetch settles (not after the
  // awaiter's finally), so a failed fetch never leaves a rejected promise that
  // a later concurrent caller could await instead of retrying. The cleanup
  // chain is detached, so swallow its rejection to avoid an unhandled-rejection
  // warning; the returned promise still rejects for callers awaiting it.
  rdsPricingInFlight.set(region, promise);
  void promise
    .catch(() => undefined)
    .finally(() => {
      if (rdsPricingInFlight.get(region) === promise)
        rdsPricingInFlight.delete(region);
    });

  return promise;
}

/**
 * Lazily fetch and cache the `AmazonRDSOCPULicenseFees` ("Optimized License")
 * dataset for a region. This is the source for the per-vCPU-hour Windows and
 * SQL Server license rates that apply to unbundled RDS instances.
 *
 * Network/parse failures are swallowed (an empty map is cached) so that a
 * transient OCPU outage degrades gracefully to a compute-only estimate rather
 * than failing the whole assessment.
 */
async function loadOcpuLicenseDataset(region: string): Promise<void> {
  const cached = ocpuLicenseData.get(region);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return;

  const existing = ocpuLicenseInFlight.get(region);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const response = await fetch(
        `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDSOCPULicenseFees/current/${region}/index.json`,
      ).then((r) => r.json());

      ocpuLicenseData.set(region, {
        data: buildOcpuLicensePriceMap(response),
        fetchedAt: Date.now(),
      });
    } catch (error) {
      console.log(
        `Failed to load OCPU license pricing dataset for ${region}:`,
        error,
      );
      ocpuLicenseData.set(region, { data: new Map(), fetchedAt: Date.now() });
    }
  })();

  // Clear the in-flight ref on settle (see loadPricingDataset). This dataset's
  // errors are swallowed inside the IIFE, so the promise never rejects, but the
  // settle-time cleanup keeps the dedup pattern uniform.
  ocpuLicenseInFlight.set(region, promise);
  void promise
    .catch(() => undefined)
    .finally(() => {
      if (ocpuLicenseInFlight.get(region) === promise)
        ocpuLicenseInFlight.delete(region);
    });

  return promise;
}

/**
 * Build a composite lookup key for an OCPU license rate.
 */
function buildOcpuLookupKey(
  licenseType: 'Windows' | 'SQLServer',
  databaseEdition: string,
): string {
  return `${licenseType}|${databaseEdition}`;
}

/**
 * Look up the Windows + SQL Server per-vCPU-hour license rates for a given
 * SQL Server edition in a region.
 *
 * @param region - AWS region code (e.g. 'us-east-1')
 * @param databaseEdition - Edition as it appears in the RDS dataset
 *   (e.g. 'Standard', 'Enterprise', 'Web')
 * @returns Per-vCPU-hour Windows and SQL Server rates (either may be undefined
 *   if AWS does not publish a rate for that edition, e.g. SQL Server is not
 *   charged on developer editions).
 */
export async function getOcpuLicenseRates(
  region: string,
  databaseEdition: string,
): Promise<OcpuLicenseRates> {
  await loadOcpuLicenseDataset(region);
  const map = ocpuLicenseData.get(region)?.data;
  if (!map) return {};

  const windows = map.get(buildOcpuLookupKey('Windows', databaseEdition));
  const sqlServer = map.get(buildOcpuLookupKey('SQLServer', databaseEdition));

  return {
    windowsPerVCpuHourUSD: windows?.perVCpuHourUSD,
    sqlServerPerVCpuHourUSD: sqlServer?.perVCpuHourUSD,
  };
}

export async function getPricingMap(
  region: string,
): Promise<Map<string, RdsInstancePrice> | undefined> {
  await loadPricingDataset(region);
  return rdsPricingData.get(region)?.data;
}

/**
 * Get the storage pricing map for a given region.
 * The map is keyed by a composite key: `${storageType}|${databaseEngine}|${deploymentOption}`
 */
export async function getStoragePricingMap(
  region: string,
): Promise<Map<string, RdsStoragePriceEntry> | undefined> {
  await loadPricingDataset(region);
  return rdsPricingData.get(region)?.storageData;
}

/**
 * Look up storage pricing rates for a specific combination of parameters.
 *
 * @param region - AWS region code (e.g. 'us-east-1')
 * @param storageType - Storage type: 'gp3', 'gp2', 'io1', or 'io2'
 * @param databaseEngine - Database engine name as it appears in pricing (e.g. 'Oracle', 'SQL Server')
 * @param deploymentOption - Deployment option (e.g. 'Single-AZ', 'Multi-AZ')
 * @returns RdsStoragePricing rates or undefined if not found
 */
export async function getStoragePricing(
  region: string,
  storageType: StorageType,
  databaseEngine: string,
  deploymentOption: string,
): Promise<RdsStoragePricing | undefined> {
  const storageMap = await getStoragePricingMap(region);
  if (!storageMap) return undefined;

  const key = buildStorageLookupKey(
    storageType,
    databaseEngine,
    deploymentOption,
  );
  const entry = storageMap.get(key);

  if (!entry) return undefined;

  return {
    storagePerGBMonth: entry.storagePerGBMonth ?? 0,
    iopsPerIOPSMonth: entry.iopsPerIOPSMonth,
    throughputPerMiBpsMonth: entry.throughputPerMiBpsMonth,
  };
}

/**
 * Look up vCPU and memory specs for an RDS instance type from the already-cached
 * pricing dataset. Used as a fallback for RDS-only instance families that do not
 * exist in EC2 and therefore cannot be queried via DescribeInstanceTypes.
 */
export async function getInstanceSpecsFromPricing(
  region: string,
  instanceType: string,
  databaseEngine?: string,
): Promise<{ vCPU: number; memoryGiB: number } | undefined> {
  const pricing = await getPricingMap(region);
  if (!pricing) return undefined;
  for (const entry of pricing.values()) {
    if (
      entry.instanceType === instanceType &&
      (!databaseEngine || entry.databaseEngine === databaseEngine) &&
      entry.vcpu &&
      entry.memoryGiB
    ) {
      return { vCPU: entry.vcpu, memoryGiB: entry.memoryGiB };
    }
  }
  return undefined;
}

/**
 * The `databaseEdition` used in the pricing dataset for each SQL Server
 * Developer Edition variant.
 *
 * AWS publishes Developer pricing under three distinct edition strings, with
 * different SKU shapes:
 * - `'Developer'` — the RDS Custom fleet that serves Developer on 2019/2022
 *   (`deploymentModel: 'Custom'`, `engineMediaType: 'Customer-provided'`,
 *   `licenseModel: 'NA'`).
 * - `'Enterprise Developer'` / `'Standard Developer'` — the 2025 `sqlserver-dev-ee`
 *   / `sqlserver-dev-se` engines, published as regular RDS SKUs with
 *   `licenseModel: 'Bring your own media'` and `unbundledLicensing: 'TRUE'`.
 */
export const DEVELOPER_PRICING_EDITIONS = {
  legacy: 'Developer',
  ee: 'Enterprise Developer',
  se: 'Standard Developer',
} as const;

/**
 * The `databaseEdition` string the `AmazonRDSOCPULicenseFees` offer uses for the
 * BYOM variant of a SQL Server edition.
 *
 * Three different spellings of "BYOM" are in play across the AWS datasets, so
 * this mapping cannot be derived by string surgery:
 * - `AmazonRDSOCPULicenseFees` (license rates) → `'Enterprise - BYOM'` /
 *   `'Standard - BYOM'` (spaces around the dash);
 * - `AmazonRDS` BYOM *instance* SKUs → plain `'Enterprise'` / `'Standard'`
 *   (distinguished by `licenseModel: 'Bring your own media'`);
 * - `AmazonRDS` BYOM *storage* SKUs → `'Enterprise-BYOM'` / `'Standard-BYOM'`.
 *
 * Only the Windows OS rate is published under these keys: BYOM means the
 * customer supplies the SQL Server license, so AWS bills no SQL Server fee (and
 * the SQL Server core-licensing floor does not apply).
 */
export const BYOM_OCPU_LICENSE_EDITIONS: Record<string, string> = {
  Enterprise: 'Enterprise - BYOM',
  Standard: 'Standard - BYOM',
};

/**
 * Instance classes AWS publishes a **BYOM** price for under a given SQL Server
 * edition, in this region — i.e. the classes that can actually be deployed and
 * costed as "Bring your own media".
 *
 * This is the engine's BYOM eligibility source for both the region gate and the
 * instance-family gate, because `DescribeOrderableDBInstanceOptions` cannot
 * answer it: `bring-your-own-media` is a valid `LicenseModel` for
 * `sqlserver-ee`/`sqlserver-se`, but it returns zero orderable options unless
 * the account has completed the BYOM own-media prerequisite (verified across
 * every 15/16/17 minor version in us-east-1, ap-southeast-2 and eu-west-1).
 * Published pricing, by contrast, enumerates exactly the regions/editions/classes
 * AWS offers BYOM on.
 *
 * Only regular-RDS rows count: RDS Custom BYOM is priced from its own
 * `deploymentModel: 'Custom'` SKUs and is selected by media type instead.
 */
export async function getSqlServerByomInstanceClasses(
  region: string,
  databaseEdition: string,
): Promise<Set<string>> {
  const result = new Set<string>();
  const pricing = await getPricingMap(region);
  if (!pricing) return result;
  for (const entry of pricing.values()) {
    if (
      entry.databaseEngine === 'SQL Server' &&
      entry.licenseModel === 'Bring your own media' &&
      entry.deploymentModel !== 'Custom' &&
      entry.databaseEdition === databaseEdition &&
      entry.instanceType
    ) {
      result.add(entry.instanceType);
    }
  }
  return result;
}

/**
 * Instance classes AWS publishes a price for under a given SQL Server
 * `databaseEdition`, for this region.
 *
 * Used as the class source for Developer Edition on versions with no queryable
 * RDS Custom template: the Developer engines are CEV-gated so
 * DescribeOrderableDBInstanceOptions cannot answer, but the published price rows
 * enumerate exactly the classes that can be deployed *and* costed. Region-aware,
 * since the published set differs per region.
 */
export async function getSqlServerInstanceClassesForEdition(
  region: string,
  databaseEdition: string,
): Promise<Set<string>> {
  const result = new Set<string>();
  const pricing = await getPricingMap(region);
  if (!pricing) return result;
  for (const entry of pricing.values()) {
    if (
      entry.databaseEngine === 'SQL Server' &&
      entry.databaseEdition === databaseEdition &&
      entry.instanceType
    ) {
      result.add(entry.instanceType);
    }
  }
  return result;
}

/**
 * Build a map of vCPU/memory specs for every instance type of a given database
 * engine, from the already-cached pricing dataset. Keyed by instance type
 * (e.g. `db.m7i.8xlarge`).
 *
 * The vCPU count is engine-specific: RDS for SQL Server uses an optimized
 * ("half-core") CPU configuration, so the same physical instance reports fewer
 * vCPUs under SQL Server (e.g. 16) than under Oracle/PostgreSQL or the raw EC2
 * `DescribeInstanceTypes` API (e.g. 32). Callers must therefore resolve specs
 * per engine rather than from the engine-agnostic EC2 API, otherwise vCPU-based
 * filtering, display, and (crucially) per-vCPU SQL Server license fees are
 * computed against the wrong core count.
 */
export async function getInstanceSpecsMapFromPricing(
  region: string,
  databaseEngine: string,
): Promise<Map<string, { vCPU: number; memoryGiB: number }>> {
  const result = new Map<string, { vCPU: number; memoryGiB: number }>();
  const pricing = await getPricingMap(region);
  if (!pricing) return result;
  for (const entry of pricing.values()) {
    if (
      entry.databaseEngine === databaseEngine &&
      entry.vcpu &&
      entry.memoryGiB &&
      !result.has(entry.instanceType)
    ) {
      result.set(entry.instanceType, {
        vCPU: entry.vcpu,
        memoryGiB: entry.memoryGiB,
      });
    }
  }
  return result;
}

/**
 * Build a composite lookup key for storage pricing.
 */
function buildStorageLookupKey(
  storageType: StorageType,
  databaseEngine: string,
  deploymentOption: string,
): string {
  return `${storageType}|${databaseEngine}|${deploymentOption}`;
}

/**
 * Map volumeType attribute from the pricing JSON to our StorageType.
 */
function volumeTypeToStorageType(
  volumeType: string,
  productFamily: string,
): StorageType | undefined {
  // Database Storage product family
  if (productFamily === 'Database Storage') {
    if (volumeType === 'General Purpose-GP3') return 'gp3';
    if (volumeType === 'General Purpose') return 'gp2';
    if (volumeType === 'Provisioned IOPS') return 'io1';
    if (volumeType === 'Provisioned IOPS-IO2') return 'io2';
  }
  // Provisioned IOPS product family
  if (productFamily === 'Provisioned IOPS') {
    // Some engines/deployments (e.g. SQL Server Multi-AZ) expose gp3 IOPS SKUs
    // with an explicit volumeType rather than relying on groupDescription.
    if (volumeType === 'General Purpose-GP3') return 'gp3';
    if (volumeType === 'Provisioned IOPS-IO2') return 'io2';
    // io1 entries have volumeType "Provisioned IOPS" or no volumeType
    if (volumeType === 'Provisioned IOPS') return 'io1';
  }
  // Provisioned Throughput product family (always gp3)
  if (productFamily === 'Provisioned Throughput') {
    if (
      volumeType === 'General Purpose-GP3' ||
      volumeType === '' ||
      !volumeType
    )
      return 'gp3';
  }
  return undefined;
}

/**
 * Determine the storage type for a "Provisioned IOPS" product entry
 * using the groupDescription field when volumeType is absent.
 */
function iopsGroupDescriptionToStorageType(
  groupDescription: string,
): StorageType | undefined {
  if (groupDescription === 'RDS Provisioned GP3 IOPS') return 'gp3';
  if (groupDescription === 'RDS Provisioned IOPS') return 'io1';
  if (groupDescription === 'RDS Provisioned IO2 IOPS') return 'io2';
  return undefined;
}

function buildInstancePriceMap(
  pricingIndex: any,
): Map<string, RdsInstancePrice> {
  const map = new Map<string, RdsInstancePrice>();

  // index products by sku
  for (const [sku, product] of Object.entries(pricingIndex.products) as [
    string,
    any,
  ]) {
    if (product.productFamily !== 'Database Instance') continue;
    const attributes = product.attributes;
    map.set(sku, {
      sku,
      instanceType: attributes.instanceType,
      region: attributes.regionCode,
      databaseEngine: attributes.databaseEngine,
      databaseEdition: attributes.databaseEdition,
      licenseModel: attributes.licenseModel,
      deploymentOption: attributes.deploymentOption,
      deploymentModel: attributes.deploymentModel,
      engineMediaType: attributes.engineMediaType,
      usagetype: attributes.usagetype,
      unbundledLicensing:
        attributes.unbundledLicensing === undefined
          ? undefined
          : attributes.unbundledLicensing === 'TRUE',
      vcpu: attributes.vcpu ? parseInt(attributes.vcpu, 10) : undefined,
      memoryGiB: attributes.memory
        ? parseFloat(attributes.memory.replace(/[^0-9.]/g, ''))
        : undefined,
      reserved: [],
    });
  }

  // populate on-demand pricing
  for (const [sku, skuTerms] of Object.entries(pricingIndex.terms.OnDemand) as [
    string,
    any,
  ]) {
    const entry = map.get(sku);
    if (!entry) continue;

    for (const term of Object.values(skuTerms) as any[]) {
      const dimension = Object.values(term.priceDimensions).find(
        (d: any) => d.unit === 'Hrs',
      ) as any;
      if (dimension) {
        entry.onDemandHourlyUSD = parseFloat(dimension.pricePerUnit.USD);
        break;
      }
    }
  }

  // populate reserved pricing
  for (const [sku, skuTerms] of Object.entries(pricingIndex.terms.Reserved) as [
    string,
    any,
  ]) {
    const entry = map.get(sku);
    if (!entry) continue;

    for (const term of Object.values(skuTerms) as any[]) {
      const {
        LeaseContractLength = '',
        PurchaseOption = '',
        OfferingClass = '',
      } = term.termAttributes;

      const hourlyDimension = Object.values(term.priceDimensions).find(
        (d: any) => d.unit === 'Hrs',
      ) as any;
      const upfrontDimension = Object.values(term.priceDimensions).find(
        (d: any) => d.unit === 'Quantity',
      ) as any;

      const hourlyUSD = hourlyDimension
        ? parseFloat(hourlyDimension.pricePerUnit.USD)
        : 0;
      const upfrontUSD = upfrontDimension
        ? parseFloat(upfrontDimension.pricePerUnit.USD)
        : 0;
      const years = LeaseContractLength.startsWith('3') ? 3 : 1;
      const effectiveHourlyUSD = upfrontUSD / (years * 24 * 365) + hourlyUSD;

      entry.reserved.push({
        leaseContractLength: LeaseContractLength,
        purchaseOption: PurchaseOption,
        offeringClass: OfferingClass,
        hourlyUSD,
        upfrontUSD,
        effectiveHourlyUSD,
      });
    }
  }

  return map;
}

/**
 * Build a map of OCPU license rates from the `AmazonRDSOCPULicenseFees`
 * pricing dataset.
 *
 * The dataset is small (one "Optimized License" product per
 * licenseType × databaseEdition combination, e.g. Windows/Standard,
 * SQLServer/Enterprise). Each product has a single OnDemand price dimension
 * priced per `vCPU-Hour`. The map is keyed by `${licenseType}|${databaseEdition}`.
 */
function buildOcpuLicensePriceMap(
  pricingIndex: any,
): Map<string, OcpuLicensePriceEntry> {
  const map = new Map<string, OcpuLicensePriceEntry>();
  if (!pricingIndex?.products) return map;

  // Index license products by sku so we can join them to OnDemand terms.
  const skuMeta = new Map<
    string,
    { licenseType: 'Windows' | 'SQLServer'; databaseEdition: string }
  >();
  for (const [sku, product] of Object.entries(pricingIndex.products) as [
    string,
    any,
  ][]) {
    if (product.productFamily !== 'Optimized License') continue;
    const attributes = product.attributes ?? {};
    const licenseType = attributes.licenseType;
    const databaseEdition = attributes.databaseEdition;
    if (
      (licenseType !== 'Windows' && licenseType !== 'SQLServer') ||
      !databaseEdition
    )
      continue;
    skuMeta.set(sku, { licenseType, databaseEdition });
  }

  for (const [sku, skuTerms] of Object.entries(
    pricingIndex.terms?.OnDemand ?? {},
  ) as [string, any][]) {
    const meta = skuMeta.get(sku);
    if (!meta) continue;

    for (const term of Object.values(skuTerms) as any[]) {
      const dimension = Object.values(term.priceDimensions).find(
        (d: any) => d.unit === 'vCPU-Hour',
      ) as any;
      if (!dimension) continue;
      const perVCpuHourUSD = parseFloat(dimension.pricePerUnit?.USD ?? '0');
      map.set(buildOcpuLookupKey(meta.licenseType, meta.databaseEdition), {
        licenseType: meta.licenseType,
        databaseEdition: meta.databaseEdition,
        perVCpuHourUSD,
      });
      break;
    }
  }

  return map;
}

/**
 * Build a map of storage pricing entries from the AWS pricing dataset.
 *
 * The map is keyed by `${storageType}|${databaseEngine}|${deploymentOption}`.
 * Each entry aggregates the storage GB rate, IOPS rate, and throughput rate
 * from three separate product families in the pricing JSON:
 *   - "Database Storage" → storagePerGBMonth (unit: GB-Mo)
 *   - "Provisioned IOPS" → iopsPerIOPSMonth (unit: IOPS-Mo)
 *   - "Provisioned Throughput" → throughputPerMiBpsMonth (unit: MBPS-Mo)
 */
function buildStoragePriceMap(
  pricingIndex: any,
): Map<string, RdsStoragePriceEntry> {
  const map = new Map<string, RdsStoragePriceEntry>();

  // Collect SKUs for storage-related product families
  const storageSKUs = new Map<
    string,
    {
      storageType: StorageType;
      databaseEngine: string;
      deploymentOption: string;
      productFamily: string;
    }
  >();

  for (const [sku, product] of Object.entries(pricingIndex.products) as [
    string,
    any,
  ][]) {
    const family = product.productFamily;
    if (
      family !== 'Database Storage' &&
      family !== 'Provisioned IOPS' &&
      family !== 'Provisioned Throughput'
    )
      continue;

    const attributes = product.attributes;
    const databaseEngine: string = attributes.databaseEngine || '';
    const deploymentOption: string = attributes.deploymentOption || 'Single-AZ';
    const region: string = attributes.regionCode || '';

    let storageType: StorageType | undefined;

    if (family === 'Provisioned IOPS' && !attributes.volumeType) {
      // GP3 and io1 IOPS entries may lack volumeType; use groupDescription
      storageType = iopsGroupDescriptionToStorageType(
        attributes.groupDescription || '',
      );
    } else {
      storageType = volumeTypeToStorageType(
        attributes.volumeType || '',
        family,
      );
    }

    if (!storageType || !databaseEngine) continue;

    storageSKUs.set(sku, {
      storageType,
      databaseEngine,
      deploymentOption,
      productFamily: family,
    });

    // Ensure an entry exists in the map
    const key = buildStorageLookupKey(
      storageType,
      databaseEngine,
      deploymentOption,
    );
    if (!map.has(key)) {
      map.set(key, {
        sku: key,
        region,
        databaseEngine,
        deploymentOption,
      });
    }
  }

  // Populate pricing from OnDemand terms
  if (pricingIndex.terms?.OnDemand) {
    for (const [sku, skuTerms] of Object.entries(
      pricingIndex.terms.OnDemand,
    ) as [string, any][]) {
      const meta = storageSKUs.get(sku);
      if (!meta) continue;

      const key = buildStorageLookupKey(
        meta.storageType,
        meta.databaseEngine,
        meta.deploymentOption,
      );
      const entry = map.get(key);
      if (!entry) continue;

      // Extract the price from the first term's price dimensions
      for (const term of Object.values(skuTerms) as any[]) {
        const dimensions = Object.values(term.priceDimensions) as any[];
        for (const dimension of dimensions) {
          const priceUSD = parseFloat(dimension.pricePerUnit?.USD || '0');
          if (priceUSD === 0) continue;

          if (
            meta.productFamily === 'Database Storage' &&
            dimension.unit === 'GB-Mo'
          ) {
            entry.storagePerGBMonth = priceUSD;
          } else if (
            meta.productFamily === 'Provisioned IOPS' &&
            dimension.unit === 'IOPS-Mo'
          ) {
            entry.iopsPerIOPSMonth = priceUSD;
          } else if (
            meta.productFamily === 'Provisioned Throughput' &&
            dimension.unit === 'MBPS-Mo'
          ) {
            entry.throughputPerMiBpsMonth = priceUSD;
          }
        }
      }
    }
  }

  return map;
}
