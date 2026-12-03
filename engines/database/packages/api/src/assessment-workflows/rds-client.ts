/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ec2 from '@aws-sdk/client-ec2';
import * as rds from '@aws-sdk/client-rds';

import {
  DeploymentEnvironmentSchema,
  DeploymentEnvironment,
  FilterCriteria,
  RdsInstancePricing,
  RdsInstanceSpec,
  RdsLicensePricing,
  ReadReplicaSizing,
  SqlServerEdition,
  StorageType,
} from './types';
import {
  BYOM_OCPU_LICENSE_EDITIONS,
  DEVELOPER_PRICING_EDITIONS,
  getInstanceSpecsFromPricing,
  getInstanceSpecsMapFromPricing,
  getOcpuLicenseRates,
  getPricingMap,
  getSqlServerInstanceClassesForEdition,
  getStoragePricing,
  type RdsInstancePrice,
} from './pricing-client';
import {
  getSavingsPlanLoadError,
  getSavingsPlanRateForInstance,
  type SavingsPlanLoadError,
} from './saving-plan-client';

import { MAX_TOTAL_VOLUMES } from './storage-volume-planner';

/**
 * Thrown when no orderable engine version exists for the requested engine at the
 * requested major version — e.g. RDS Custom for SQL Server has no template for
 * SQL Server 2016 (major 14), which is only offered on 2019 (15) and 2022 (16).
 *
 * This is a real, actionable constraint rather than an internal fault, so
 * engine-specific sizing translates it into a specialist-routed assessment
 * error (with an actionable message) instead of letting a bare Error surface as
 * an opaque UNKNOWN_ERROR.
 */
export class EngineVersionNotAvailableError extends Error {
  constructor(
    public engine: string,
    public majorVersion: string | number,
  ) {
    super(`No engine version found for major version ${majorVersion}`);
    this.name = 'EngineVersionNotAvailableError';
  }
}

/**
 * Minimum number of vCPUs SQL Server is licensed for on RDS. SQL Server
 * per-core licensing enforces a 4-core floor, so an instance with fewer than
 * 4 vCPUs is still billed the SQL Server license for 4. (Windows OS licensing
 * has no such floor and is billed on the instance's actual vCPU count.)
 */
const SQL_SERVER_MIN_LICENSED_VCPU = 4;

/**
 * Map an RDS engine string (e.g. `sqlserver-se`, `oracle-ee`) to the
 * `databaseEngine` value used throughout the pricing dataset (`'SQL Server'`
 * or `'Oracle'`). This value selects the engine-specific pricing and spec
 * records — notably the correct (engine-specific) vCPU count, which differs
 * between SQL Server and Oracle/PostgreSQL for the same instance class.
 */
function engineToDatabaseEngine(engine: string): 'Oracle' | 'SQL Server' {
  return engine.toLowerCase().startsWith('oracle') ? 'Oracle' : 'SQL Server';
}

interface StorageInfo {
  storageType: StorageType;
  minStorageGiB: number;
  maxStorageGiB: number;
  supportsIops: boolean;
  maxIopsPerDbInstance?: number;
  maxIopsPerGib?: number;
  maxStorageThroughputPerDbInstance?: number;
  supportsAdditionalStorageVolumes: boolean;
  supportedAdditionalVolumeMaxGiBByType?: Partial<Record<StorageType, number>>;
}

function getSupportedAdditionalVolumeMaxGiB(storage: StorageInfo): number {
  if (!storage.supportsAdditionalStorageVolumes) return 0;
  return (
    storage.supportedAdditionalVolumeMaxGiBByType?.[storage.storageType] ?? 0
  );
}

/**
 * Map an effective license type to the `licenseModel` string used by the
 * AWS Pricing dataset. `rds-li` is always "License included". For a
 * bring-your-own license the model is engine-specific: SQL Server uses
 * "Bring your own media" (BYOM, via Microsoft License Mobility through
 * Software Assurance), whereas Oracle uses "Bring your own license" (BYOL).
 * Using the wrong string finds no pricing rows for the engine.
 *
 * Exported for unit testing of the engine-specific license-model mapping.
 */
export function pricingLicenseModel(
  engine: string,
  effectiveLicenseType: string,
) {
  if (effectiveLicenseType === 'rds-li') return 'License included';
  return engine.startsWith('sqlserver')
    ? 'Bring your own media'
    : 'Bring your own license';
}

/**
 * Map an effective license type to the `LicenseModel` filter accepted by
 * `DescribeOrderableDBInstanceOptions`.
 *
 * SQL Server has no BYOL, and that holds for the RDS Custom engines too:
 * `custom-sqlserver-*` only publishes `license-included` options. Asking for
 * `bring-your-own-license` does not merely return zero rows — it fails the call
 * with `InvalidParameterCombination: Cannot find version <v> for <engine>`, at
 * every engine version. The BYOM vs LI distinction is applied later, during
 * pricing, via `pricingLicenseModel`.
 *
 * Exported for unit testing of the engine-specific mapping.
 */
export function orderableLicenseModel(
  engine: string,
  effectiveLicenseType: string,
): 'license-included' | 'bring-your-own-license' {
  const isSqlServer =
    engine.startsWith('sqlserver') || engine.startsWith('custom-sqlserver');
  return effectiveLicenseType === 'rds-li' || isSqlServer
    ? 'license-included'
    : 'bring-your-own-license';
}

/**
 * Whether an RDS Database Savings Plan can be applied to a given price row.
 *
 * A Database Savings Plan discounts the **instance (compute) price only**, and
 * only for **unbundled** prices. It therefore does NOT apply to a *bundled*
 * license-included instance, where the OS / engine license is fused into a
 * single hourly rate with no separable instance-price component (e.g. previous-
 * generation RDS for SQL Server License Included, or Oracle License Included).
 *
 * Eligible (SP applies to the compute rate):
 * - Unbundled license-included instances (`unbundledLicensing === true`) — the
 *   hourly rate is compute-only; the license is billed separately (and stays at
 *   on-demand, NOT discounted by the plan).
 * - BYOL / BYOM instances — the hourly rate is compute-only by definition.
 * - "No license required" engines (MySQL, PostgreSQL, MariaDB) — the rate is
 *   pure compute.
 *
 * Not eligible (no separable instance price → skip SP):
 * - Bundled license-included instances: `licenseModel === 'License included'`
 *   with `unbundledLicensing !== true`.
 * - RDS Custom (handled separately by the caller via `customMediaType`).
 *
 * Exported for unit testing of the eligibility rule in isolation.
 */
export function isSavingsPlanEligible(
  licenseModel: string | undefined,
  unbundledLicensing: boolean | undefined,
): boolean {
  const isBundledLicenseIncluded =
    licenseModel === 'License included' && unbundledLicensing !== true;
  return !isBundledLicenseIncluded;
}

/**
 * Whether a price row is an unused-capacity rate rather than the rate for a
 * running instance.
 *
 * AWS publishes, for most classes, an `UnusedBox:<size>` SKU beside the
 * `InstanceUsage:<size>` one, matching on every attribute this module selects
 * by (instanceType, engine, edition, licenseModel, deploymentOption). It is the
 * charge for *unused* reserved/committed capacity — never what a cost estimate
 * for a running database should be built from.
 *
 * It matters beyond tidiness because the two rows are NOT equivalent: they
 * carry the same hourly price, but the `UnusedBox` row omits the
 * `unbundledLicensing` attribute. Selecting it therefore makes an unbundled SQL
 * Server instance look bundled, which drops the separately billed Windows + SQL
 * Server license from every pricing scenario and silently omits the Savings
 * Plan one — while the compute figure still looks right. Which row came first
 * in the offer file decided it, so the same family could be costed correctly at
 * one size and under-reported at the next, and AWS republishing the file could
 * flip either.
 *
 * `usagetype` is `<kind>:<size>`, and the kind is REGION-PREFIXED everywhere
 * except us-east-1: `UnusedBox:db.r7i.2xl` in us-east-1, but
 * `APS2-UnusedBox:db.r7i.2xl` in ap-southeast-2 (likewise `EU-`, `USW2-`, …).
 * So the prefix has to be tolerated rather than assumed absent — matching only
 * the bare form would leave this a no-op in every region but one, including the
 * ap-southeast-2 instance CI deploys to and runs the e2e suite against.
 *
 * Exported for unit testing.
 */
export function isUnusedCapacityPrice(price: { usagetype?: string }): boolean {
  const kind = price.usagetype?.split(':')[0];
  return kind === 'UnusedBox' || (kind?.endsWith('-UnusedBox') ?? false);
}

/**
 * Resolve which RDS Custom price SKU (by `engineMediaType`) applies for a
 * custom engine, or `undefined` for a regular (non-custom) engine.
 *
 * RDS Custom SKUs (`deploymentModel: "Custom"`) carry `licenseModel: "NA"` and
 * therefore can never be matched by the regular `licenseModel` filter — they
 * must be selected by media type instead, and they are priced materially
 * differently from the regular RDS SKUs (the regular price is what the engine
 * previously — incorrectly — reported for RDS Custom recommendations):
 *
 * - License Included → `'AWS-provided'` media (SQL Server + OS license bundled
 *   into the instance hour).
 * - BYOM / BYOL → `'Customer-provided'` media (compute + RDS Custom automation
 *   only; the customer supplies the license via License Mobility / BYOL).
 *
 * The distinction is driven off the *license type* (which in turn is derived
 * from the RDS Custom target: License-Included vs BYOM/BYOL), not the engine
 * name, so it works uniformly for SQL Server and Oracle custom engines.
 *
 * Exported for unit testing of the media-type mapping.
 */
export function rdsCustomMediaType(
  isCustomEngine: boolean,
  licenseType: string,
): 'AWS-provided' | 'Customer-provided' | undefined {
  if (!isCustomEngine) return undefined;
  return licenseType === 'rds-li' ? 'AWS-provided' : 'Customer-provided';
}

/**
 * Number of SDK retry attempts. Under a mass assessment dozens of records
 * resolve credentials and hit the RDS/EC2 describe APIs at once; on EC2 those
 * credentials come from IMDSv2, which throttles concurrent cold lookups and
 * sporadically surfaces `Could not load credentials from any providers`.
 * Adaptive retry mode adds client-side rate limiting on top of the extra
 * attempts, smoothing those transient failures.
 */
const SDK_MAX_ATTEMPTS = 5;

/**
 * Memoized SDK clients, keyed by region. Constructing a client per call forced
 * every call to re-resolve credentials through the default provider chain
 * (IMDSv2 on EC2). Sharing one client per region lets the chain cache
 * credentials internally and keeps IMDS pressure bounded.
 */
const rdsClients = new Map<string, rds.RDSClient>();
const ec2Clients = new Map<string, ec2.EC2Client>();

function getRdsClient(region: string): rds.RDSClient {
  let client = rdsClients.get(region);
  if (!client) {
    client = new rds.RDSClient({
      region,
      maxAttempts: SDK_MAX_ATTEMPTS,
      retryMode: 'adaptive',
    });
    rdsClients.set(region, client);
  }
  return client;
}

function getEc2Client(region: string): ec2.EC2Client {
  let client = ec2Clients.get(region);
  if (!client) {
    client = new ec2.EC2Client({
      region,
      maxAttempts: SDK_MAX_ATTEMPTS,
      retryMode: 'adaptive',
    });
    ec2Clients.set(region, client);
  }
  return client;
}

// Cache for orderable instance options. Stores the in-flight Promise (not the
// resolved value) so concurrent identical lookups during a mass assessment
// share one API round-trip instead of all missing the cache and refetching.
const orderableInstanceCache = new Map<string, Promise<any>>();
const ec2SpecsCache = new Map<
  string,
  Promise<Map<string, { vCPU: number; memoryGiB: number; networkGbps: number }>>
>();

function getCacheKey(
  region: string,
  engine: string,
  engineVersion: string,
  licenseModel: string,
): string {
  return `${region}:${engine}:${engineVersion}:${licenseModel}`;
}

/**
 * Map a custom engine name (custom-sqlserver-*) to its regular RDS
 * counterpart. The pricing and EC2-spec datasets are keyed on the regular
 * engine, so those lookups use this mapping. Orderable classes and versions
 * are looked up against the custom engine directly (see filterInstanceTypes),
 * since RDS Custom offers a smaller instance set than regular RDS.
 */
export function toRegularEngine(
  engine: string,
  engineVersion: string | number,
): string {
  let regularEngine = engine;
  if (engine.startsWith('custom-')) {
    regularEngine = engine.replace('custom-', '');
  }

  // oracle 21 and newer only works with container database (cdb) engine, so we need to add the cdb suffix
  if (regularEngine.startsWith('oracle') && Number(engineVersion) >= 21) {
    regularEngine = `${regularEngine}-cdb`;
  }

  return regularEngine;
}

/**
 * Minimum allocated storage (GiB) per storage type for an engine, straight from
 * rds:DescribeOrderableDBInstanceOptions.
 *
 * Needed BEFORE candidate filtering, because SQL Server's storage-type decision
 * weighs gp3's IOPS-per-GiB ceiling against the allocated size and a size below
 * the orderable minimum understates that ceiling, pushing the recommendation to
 * io2 unnecessarily. At that point no instance class has been chosen, so this
 * takes the minimum across all classes for the (engine, version, region,
 * license) tuple -- which is exactly how the orderable cache is already keyed,
 * so this reuses the same cached fetch rather than adding a round trip.
 *
 * Returns an empty object when the API reports nothing; callers must not
 * substitute a default.
 */
export async function getMinStorageByType(criteria: {
  region: string;
  engine: string;
  engineVersion: number | string;
  licenseType: FilterCriteria['licenseType'];
}): Promise<Partial<Record<StorageType, number>>> {
  const engine = toRegularEngine(criteria.engine, criteria.engineVersion);
  const lookupEngine = criteria.engine.startsWith('custom-')
    ? criteria.engine
    : engine;

  const engineVersion = await getEngineVersion(
    criteria.region,
    lookupEngine,
    criteria.engineVersion,
  );
  if (!engineVersion) return {};

  // Only region / engine / engineVersion / licenseType are read downstream (the
  // orderable cache key and the DescribeOrderableDBInstanceOptions request); the
  // sizing-specific FilterCriteria fields are irrelevant to a minimum lookup.
  const instanceMap = await getInstanceClassesWithStorage(
    { ...criteria, engine: lookupEngine } as FilterCriteria,
    engineVersion,
  );

  const mins: Partial<Record<StorageType, number>> = {};
  for (const storageInfos of instanceMap.values()) {
    for (const s of storageInfos) {
      if (!s.minStorageGiB) continue;
      const type = s.storageType as StorageType;
      const current = mins[type];
      if (current === undefined || s.minStorageGiB < current) {
        mins[type] = s.minStorageGiB;
      }
    }
  }
  return mins;
}

export async function filterInstanceTypes(
  criteria: FilterCriteria,
): Promise<RdsInstanceSpec[]> {
  const isCustomEngine = criteria.engine.startsWith('custom-');
  const engine = toRegularEngine(criteria.engine, criteria.engineVersion);

  // RDS Custom orderable classes and versions are a subset of regular RDS, so
  // look them up against the custom engine directly.
  const lookupEngine = isCustomEngine ? criteria.engine : engine;

  // Warm the pricing cache before getEC2Specs runs so the fallback for
  // RDS-only instance families (which don't exist in EC2) is available.
  await getPricingMap(criteria.region);

  // get engine version for a given major version
  const engineVersion = await getEngineVersion(
    criteria.region,
    lookupEngine,
    criteria.engineVersion,
  );

  if (!engineVersion) {
    throw new EngineVersionNotAvailableError(
      lookupEngine,
      criteria.engineVersion,
    );
  }

  // When querying orderable instances for a custom engine mapped to its
  // regular counterpart, force license-included for engines that don't
  // support BYOL (e.g. sqlserver-se, sqlserver-web). Oracle engines
  // support both license models so we preserve the original choice.
  // Additionally, oracle-ee only supports BYOL — force it regardless of
  // the requested license type to avoid AWS API rejection.
  const byolOnlyEngines = ['oracle-ee'];
  const byolEngines = [...byolOnlyEngines, 'oracle-se2'];
  let effectiveLicenseType = criteria.licenseType;
  if (byolOnlyEngines.includes(engine) && criteria.licenseType === 'rds-li') {
    // Engine doesn't support license-included; fall back to BYOL
    effectiveLicenseType = 'rds-byol';
  } else if (
    isCustomEngine &&
    criteria.licenseType !== 'rds-li' &&
    !byolEngines.includes(engine)
  ) {
    effectiveLicenseType = 'rds-li';
  }

  // get instance classes from rds with storage info
  const unfilteredInstanceMap = await getInstanceClassesWithStorage(
    { ...criteria, engine: lookupEngine, licenseType: effectiveLicenseType },
    engineVersion,
  );

  const instanceMap =
    criteria.environment === DeploymentEnvironmentSchema.enum.prod
      ? new Map(
          (Array.from(unfilteredInstanceMap) as [string, any][]).filter(
            ([key]) => !key.startsWith('db.t'),
          ),
        )
      : unfilteredInstanceMap;

  // fetch ec2 specs for all unique instance classes
  const instanceClasses = Array.from(instanceMap.keys()) as string[];
  const ec2Specs = await getEC2Specs(
    criteria.region,
    instanceClasses,
    engineToDatabaseEngine(engine),
  );

  // filter and combine
  const results: RdsInstanceSpec[] = [];
  let processedCount = 0;
  const totalCount = instanceMap.size;

  for (const [instanceClass, storageOptions] of instanceMap) {
    const specs = ec2Specs.get(instanceClass);
    if (!specs) continue;

    // filter by vcpu and memory
    if (criteria.minvCPU && specs.vCPU < criteria.minvCPU) continue;
    if (criteria.minMemoryGiB && specs.memoryGiB < criteria.minMemoryGiB)
      continue;

    // filter by storage options. An instance class qualifies if either its
    // primary volume covers minStorageGiB, or — for Oracle / SQL Server with
    // additional-volumes support — the primary plus 3 additional volumes do.
    const filteredStorage = (storageOptions as StorageInfo[]).filter(
      (storage) => {
        if (
          criteria.storageType &&
          storage.storageType !== criteria.storageType
        )
          return false;
        if (criteria.minStorageGiB) {
          const additionalMaxGiB = getSupportedAdditionalVolumeMaxGiB(storage);
          const aggregateMaxGiB =
            storage.maxStorageGiB + (MAX_TOTAL_VOLUMES - 1) * additionalMaxGiB;
          if (aggregateMaxGiB < criteria.minStorageGiB) return false;
        }
        if (
          criteria.minIOPS &&
          (!storage.maxIopsPerDbInstance ||
            storage.maxIopsPerDbInstance < criteria.minIOPS)
        )
          return false;
        if (
          criteria.minThroughput &&
          storage.maxStorageThroughputPerDbInstance !== null &&
          storage.maxStorageThroughputPerDbInstance !== undefined &&
          storage.maxStorageThroughputPerDbInstance < criteria.minThroughput
        )
          return false;
        return true;
      },
    );

    if (filteredStorage.length === 0) continue;

    processedCount++;
    console.log(
      `Fetching pricing ${processedCount}/${totalCount}: ${instanceClass}`,
    );

    const pricing = await getInstancePricing(
      criteria.region,
      instanceClass,
      engine,
      pricingLicenseModel(engine, effectiveLicenseType),
      criteria.storageType,
      criteria.deploymentOption || 'Single-AZ',
      // RDS Custom engines are priced from the dedicated Custom SKUs, keyed by
      // media type derived from the ORIGINAL (un-coerced) license type.
      rdsCustomMediaType(isCustomEngine, criteria.licenseType),
      criteria.sourceEdition,
      criteria.developerPricingEdition,
    );

    // A class can be orderable but lack pricing for the requested license
    // model — e.g. SQL Server BYOM ("Bring your own media") is only offered on
    // the newer unbundled families, yet every family is orderable under
    // License included. Dropping un-priced candidates keeps `selectBestInstance`
    // from ranking a phantom $0 instance first and recommending a class that
    // can't actually be deployed with this license model.
    if (!pricing) {
      console.log(
        `Skipping ${instanceClass}: no pricing for ${pricingLicenseModel(engine, effectiveLicenseType)}`,
      );
      continue;
    }

    results.push({
      instanceType: instanceClass,
      vCPU: specs.vCPU,
      memoryGiB: specs.memoryGiB,
      storageOptions: filteredStorage.map((s) => ({
        storageType: s.storageType as StorageType,
        maxStorageGiB: s.maxStorageGiB,
        minStorageGiB: s.minStorageGiB || undefined,
        maxIops: s.maxIopsPerDbInstance,
        maxIopsPerGib: s.maxIopsPerGib,
        maxThroughputMBps: s.maxStorageThroughputPerDbInstance,
        supportsAdditionalStorageVolumes: s.supportsAdditionalStorageVolumes,
        supportedAdditionalVolumeMaxGiB:
          getSupportedAdditionalVolumeMaxGiB(s) || undefined,
      })),
      networkGbps: specs.networkGbps,
      pricing,
    });
  }

  return results;
}

/** Where a Developer Edition instance class list came from, for the event trail. */
export type DeveloperClassSource = 'rds-custom-orderable' | 'published-pricing';

export interface DeveloperEditionInstanceClasses {
  classes: Set<string>;
  source: DeveloperClassSource;
  /** The pricing `databaseEdition` these classes and prices come from. */
  pricingEdition: string;
}

/**
 * List the instance classes SQL Server Developer Edition supports for a target
 * major version, or `undefined` when neither AWS source can answer.
 *
 * The Developer engines (`sqlserver-dev-ee`/`-se`) are CEV-gated, so
 * DescribeOrderableDBInstanceOptions cannot be asked about them directly. Two
 * live sources cover it instead:
 * - Versions AWS publishes an RDS Custom template for (2019/2022): the orderable
 *   options of the matching `custom-sqlserver-*` engine, which serves Developer
 *   and needs no CEV.
 * - Otherwise (2025+): the classes AWS publishes a price for under the variant's
 *   Developer edition, which enumerate what can be deployed *and* costed.
 */
export async function getDeveloperEditionInstanceClasses(
  region: string,
  majorVersion: number,
  variant: 'ee' | 'se',
): Promise<DeveloperEditionInstanceClasses | undefined> {
  const engine = `custom-sqlserver-${variant}`;
  // RDS reports MajorEngineVersion as e.g. "15.00", matching the format used
  // elsewhere for SQL Server engine-version lookups.
  const majorEngineVersion = `${majorVersion}.00`;
  const engineVersion = await getEngineVersion(
    region,
    engine,
    majorEngineVersion,
  );

  if (engineVersion) {
    const instanceMap = await getInstanceClassesWithStorage(
      {
        engine,
        engineVersion: majorEngineVersion,
        licenseType: 'rds-li',
        region,
      } as FilterCriteria,
      engineVersion,
    );
    const classes = new Set<string>(Array.from(instanceMap.keys()) as string[]);
    if (classes.size > 0) {
      return {
        classes,
        source: 'rds-custom-orderable',
        pricingEdition: DEVELOPER_PRICING_EDITIONS.legacy,
      };
    }
  }

  const pricingEdition = DEVELOPER_PRICING_EDITIONS[variant];
  const classes = await getSqlServerInstanceClassesForEdition(
    region,
    pricingEdition,
  );
  return classes.size > 0
    ? { classes, source: 'published-pricing', pricingEdition }
    : undefined;
}

/**
 * Look up the specs + pricing for a single, explicitly-chosen RDS instance
 * class. Used when a user manually overrides `recInstanceType` during review:
 * instead of filtering/ranking candidates, we re-derive the vCPU, memory,
 * storage options and pricing for exactly the requested class so the rest of
 * the record stays internally consistent.
 *
 * Returns `undefined` when the class is not orderable for the given
 * engine/version/license/region (the caller surfaces this as a sizing failure).
 */
export async function getInstanceSpec(
  instanceClass: string,
  criteria: FilterCriteria,
): Promise<RdsInstanceSpec | undefined> {
  const engine = toRegularEngine(criteria.engine, criteria.engineVersion);
  const isCustomEngine = criteria.engine.startsWith('custom-');
  const lookupEngine = isCustomEngine ? criteria.engine : engine;

  // Warm the pricing cache so the EC2-spec fallback (RDS-only families) works.
  await getPricingMap(criteria.region);

  const engineVersion = await getEngineVersion(
    criteria.region,
    lookupEngine,
    criteria.engineVersion,
  );
  if (!engineVersion) {
    throw new EngineVersionNotAvailableError(
      lookupEngine,
      criteria.engineVersion,
    );
  }

  // Mirror the license-model normalisation used by filterInstanceTypes so the
  // orderable-options lookup matches what AWS will actually accept.
  const byolOnlyEngines = ['oracle-ee'];
  const byolEngines = [...byolOnlyEngines, 'oracle-se2'];
  let effectiveLicenseType = criteria.licenseType;
  if (byolOnlyEngines.includes(engine) && criteria.licenseType === 'rds-li') {
    effectiveLicenseType = 'rds-byol';
  } else if (
    isCustomEngine &&
    criteria.licenseType !== 'rds-li' &&
    !byolEngines.includes(engine)
  ) {
    effectiveLicenseType = 'rds-li';
  }

  const instanceMap = await getInstanceClassesWithStorage(
    { ...criteria, engine: lookupEngine, licenseType: effectiveLicenseType },
    engineVersion,
  );

  const storageInfos = instanceMap.get(instanceClass) as
    | StorageInfo[]
    | undefined;
  if (!storageInfos) {
    // Requested class is not orderable for this engine/version/license/region.
    return undefined;
  }

  const ec2Specs = await getEC2Specs(
    criteria.region,
    [instanceClass],
    engineToDatabaseEngine(engine),
  );
  const specs = ec2Specs.get(instanceClass);
  if (!specs) return undefined;

  const pricing = await getInstancePricing(
    criteria.region,
    instanceClass,
    engine,
    pricingLicenseModel(engine, effectiveLicenseType),
    criteria.storageType,
    criteria.deploymentOption || 'Single-AZ',
    // RDS Custom engines are priced from the dedicated Custom SKUs, keyed by
    // media type derived from the ORIGINAL (un-coerced) license type.
    rdsCustomMediaType(isCustomEngine, criteria.licenseType),
    criteria.sourceEdition,
    criteria.developerPricingEdition,
  );

  return {
    instanceType: instanceClass,
    vCPU: specs.vCPU,
    memoryGiB: specs.memoryGiB,
    storageOptions: storageInfos.map((s) => ({
      storageType: s.storageType,
      maxStorageGiB: s.maxStorageGiB,
      minStorageGiB: s.minStorageGiB || undefined,
      maxIops: s.maxIopsPerDbInstance,
      maxIopsPerGib: s.maxIopsPerGib,
      maxThroughputMBps: s.maxStorageThroughputPerDbInstance,
      supportsAdditionalStorageVolumes: s.supportsAdditionalStorageVolumes,
      supportedAdditionalVolumeMaxGiB:
        getSupportedAdditionalVolumeMaxGiB(s) || undefined,
    })),
    networkGbps: specs.networkGbps,
    pricing,
  };
}

/**
 * Derive the read-replica instance class from the assessed master class.
 *
 * A read replica is normally less powerful than its master, so for now every
 * replica is pinned to the `xlarge` size of the master's family, regardless of
 * the master's size. This is a deliberately simple placeholder rule — the real
 * sizing logic is pending review and will likely factor in the master's
 * vCPU/memory rather than a fixed size token.
 *
 * Preserves the master's class prefix (e.g. `db.r5.` from `db.r5.2xlarge`) and
 * swaps the size token for `xlarge`. Falls back to `db.r5.xlarge` when the
 * master class cannot be parsed.
 */
export function deriveReadReplicaInstanceType(
  masterInstanceType: string,
  eventTrail?: string[],
): string {
  const parts = masterInstanceType.split('.');
  const size = parts[parts.length - 1];
  const prefix = parts.slice(0, -1).join('.');
  if (!prefix || !size) {
    eventTrail?.push(
      `[Read Replica] Unable to parse master instance type "${masterInstanceType}"; defaulting read-replica class to db.r5.xlarge`,
    );
    return 'db.r5.xlarge';
  }

  const replicaType = `${prefix}.xlarge`;
  eventTrail?.push(
    `[Read Replica] Read-replica class for master ${masterInstanceType} is ${replicaType}`,
  );
  return replicaType;
}

/**
 * Resolve the effective number of read replicas from the questionnaire and any
 * manual override.
 *
 * - A manual override of the count always wins (clamped to 0-100).
 * - Otherwise, when read replicas are not required, the count is 0.
 * - When required, the questionnaire count is used (clamped, min 1), defaulting
 *   to 1 when it is unset/0.
 */
export function resolveReadReplicaCount(
  isReadReplicaRequired: boolean,
  questionnaireCount: number | undefined,
  overrideCount: number | undefined,
  eventTrail?: string[],
): number {
  if (overrideCount !== undefined) {
    const clamped = Math.max(0, Math.min(100, Math.floor(overrideCount)));
    eventTrail?.push(
      `[Read Replica] Using overridden read-replica count: ${clamped}`,
    );
    return clamped;
  }
  if (!isReadReplicaRequired) return 0;
  if (questionnaireCount && questionnaireCount >= 1) {
    return Math.min(100, Math.floor(questionnaireCount));
  }
  return 1;
}

/**
 * Parameters for {@link resolveReadReplicaSizing}. Mirrors the master's sizing
 * inputs so the replica is priced against the same engine/version/region and
 * its storage is costed identically to the master's.
 */
export interface ResolveReadReplicaSizingParams {
  /** The assessed master instance spec (its class seeds the replica class). */
  master: RdsInstanceSpec;
  /** Number of read replicas required (>= 1). */
  count: number;
  /** Optional manual override of the read-replica instance class. */
  instanceTypeOverride?: string;
  engine: string;
  version: number | string;
  region: string;
  licenseType: 'rds-li' | 'rds-byol' | 'rds-byom';
  environment?: DeploymentEnvironment;
  sourceEdition?: SqlServerEdition;
  eventTrail: string[];
}

/**
 * Resolve the read-replica tier: pick the replica instance class (honoring a
 * manual override, otherwise derived via {@link deriveReadReplicaInstanceType}),
 * fetch its **Single-AZ** pricing, and mirror the master's storage inputs so
 * the replica's replicated volume is costed the same way. The per-replica cost
 * (compute + storage + license) is later multiplied by `count`.
 *
 * Pricing resolution is best-effort: if the replica class is not orderable or
 * has no pricing, the sizing is still returned (with `pricing` undefined) and
 * the cost step degrades gracefully — the recommendation fields still populate.
 */
export async function resolveReadReplicaSizing(
  params: ResolveReadReplicaSizingParams,
): Promise<ReadReplicaSizing> {
  const {
    master,
    count,
    instanceTypeOverride,
    engine,
    version,
    region,
    licenseType,
    environment,
    sourceEdition,
    eventTrail,
  } = params;

  let instanceType: string;
  if (instanceTypeOverride !== undefined) {
    instanceType = instanceTypeOverride;
    eventTrail.push(
      `[Read Replica] Using overridden read-replica instance type: ${instanceType}`,
    );
  } else {
    instanceType = deriveReadReplicaInstanceType(
      master.instanceType,
      eventTrail,
    );
  }

  eventTrail.push(
    `[Read Replica] ${count} read-replica instance(s) of ${instanceType} (priced Single-AZ)`,
  );

  // Replicas replicate the master's storage, so cost the same layout.
  const storageType = master.recStorageType ?? 'gp3';
  const storage = {
    storageType,
    storageSizeGB: master.recStorageSizeGB ?? 0,
    provisionedIOPS: master.recProvisionedIOPS,
    provisionedThroughputMiBps: master.recProvisionedThroughputMiBps,
  };

  // Read replicas are always priced Single-AZ regardless of the master's
  // deployment option, so resolve pricing with deploymentOption 'Single-AZ'.
  let pricing: RdsInstancePricing | undefined;
  try {
    const spec = await getInstanceSpec(instanceType, {
      engine,
      engineVersion: version,
      licenseType,
      minIOPS: 0,
      minMemoryGiB: 0,
      minStorageGiB: 0,
      minThroughput: 0,
      minvCPU: 0,
      region,
      storageType,
      deploymentOption: 'Single-AZ',
      environment,
      sourceEdition,
    });
    pricing = spec?.pricing;
    if (!pricing) {
      eventTrail.push(
        `[Read Replica] No pricing resolved for ${instanceType}; read-replica cost will be omitted`,
      );
    }
  } catch (err) {
    eventTrail.push(
      `[Read Replica] Failed to resolve pricing for ${instanceType}: ${
        err instanceof Error ? err.message : String(err)
      }; read-replica cost will be omitted`,
    );
  }

  return { count, instanceType, pricing, storage };
}

export async function getEngineVersion(
  region: string,
  engine: string,
  majorVersion: number | string,
): Promise<string | undefined> {
  const rdsClient = getRdsClient(region);
  const majorStr = majorVersion.toString();

  // Fetch all versions for this engine and find the latest one matching
  // the requested major version. We cannot use DefaultOnly here because
  // it only returns the single overall default for the engine, which may
  // not match the requested major version.
  const allVersions: rds.DBEngineVersion[] = [];
  let marker: string | undefined;
  do {
    const command = new rds.DescribeDBEngineVersionsCommand({
      Engine: engine,
      ...(marker ? { Marker: marker } : {}),
    });
    const response = await rdsClient.send(command);
    allVersions.push(...(response.DBEngineVersions || []));
    marker = response.Marker;
  } while (marker);

  const matchingVersions = allVersions
    .filter((x) => x.MajorEngineVersion === majorStr)
    .map((x) => x.EngineVersion!)
    .sort()
    .reverse();
  return matchingVersions[0];
}

async function getInstanceClassesWithStorage(
  criteria: FilterCriteria,
  engineVersion: string,
) {
  // Check cache first
  const cacheKey = getCacheKey(
    criteria.region,
    criteria.engine || 'oracle-ee',
    engineVersion,
    orderableLicenseModel(criteria.engine, criteria.licenseType),
  );

  const cached = orderableInstanceCache.get(cacheKey);
  if (cached) {
    console.log(`Using cached orderable instance options for ${cacheKey}`);
    return cached;
  }

  // Store the in-flight Promise before awaiting so concurrent callers with the
  // same key share this one request. On failure, evict the entry so a later
  // call can retry rather than caching the rejection permanently. The identity
  // guard ensures we only evict our own promise, never a newer one another
  // caller may have already stored after we rejected.
  const promise = fetchInstanceClassesWithStorage(criteria, engineVersion);
  orderableInstanceCache.set(cacheKey, promise);
  promise.catch(() => {
    if (orderableInstanceCache.get(cacheKey) === promise)
      orderableInstanceCache.delete(cacheKey);
  });
  const instanceMap = await promise;
  console.log(`Cached orderable instance options for ${cacheKey}`);
  return instanceMap;
}

async function fetchInstanceClassesWithStorage(
  criteria: FilterCriteria,
  engineVersion: string,
): Promise<Map<string, StorageInfo[]>> {
  const rdsClient = getRdsClient(criteria.region);
  const instanceMap = new Map<string, StorageInfo[]>();

  let marker: string | undefined;

  do {
    const command = new rds.DescribeOrderableDBInstanceOptionsCommand({
      Engine: criteria.engine || 'oracle-ee',
      EngineVersion: engineVersion,
      LicenseModel: orderableLicenseModel(
        criteria.engine,
        criteria.licenseType,
      ),
      Marker: marker,
      MaxRecords: 100,
    });

    const response = await rdsClient.send(command);

    for (const option of response.OrderableDBInstanceOptions || []) {
      const instanceClass = option.DBInstanceClass!;
      let supportedAdditionalVolumeMaxGiBByType:
        | Partial<Record<StorageType, number>>
        | undefined;
      for (const additionalOption of option.AvailableAdditionalStorageVolumesOptions ??
        []) {
        if (!additionalOption.StorageType || !additionalOption.MaxStorageSize)
          continue;
        supportedAdditionalVolumeMaxGiBByType ??= {};
        supportedAdditionalVolumeMaxGiBByType[
          additionalOption.StorageType.toLowerCase() as StorageType
        ] = additionalOption.MaxStorageSize;
      }
      const storageInfo: StorageInfo = {
        storageType: option.StorageType! as StorageType,
        minStorageGiB: option.MinStorageSize || 0,
        maxStorageGiB: option.MaxStorageSize || 0,
        supportsIops: option.SupportsIops || false,
        maxIopsPerDbInstance: option.MaxIopsPerDbInstance,
        maxIopsPerGib: option.MaxIopsPerGib,
        maxStorageThroughputPerDbInstance:
          option.MaxStorageThroughputPerDbInstance,
        supportsAdditionalStorageVolumes:
          option.SupportsAdditionalStorageVolumes === true,
        supportedAdditionalVolumeMaxGiBByType,
      };

      if (!instanceMap.has(instanceClass)) {
        instanceMap.set(instanceClass, [storageInfo]);
      } else {
        const existing = instanceMap.get(instanceClass)!;
        // Only add if this storage type isn't already present
        if (!existing.some((s) => s.storageType === storageInfo.storageType)) {
          existing.push(storageInfo);
        }
      }
    }

    marker = response.Marker;
  } while (marker);

  return instanceMap;
}

function parseNetworkPerformance(performance?: string): number {
  if (!performance) return 0;

  // Extract number from strings like "Up to 10 Gigabit", "25 Gigabit", "100 Gbps"
  const match = performance.match(/(\d+(?:\.\d+)?)/);
  return match ? parseFloat(match[1]) : 0;
}

async function getEC2Specs(
  region: string,
  instanceClasses: string[],
  databaseEngine: 'Oracle' | 'SQL Server',
) {
  // Check cache first. Keyed by engine as well as region: vCPU/memory are
  // engine-specific (SQL Server uses an optimized "half-core" configuration),
  // so caching by region alone would leak one engine's core counts to another.
  // The cache stores the in-flight Promise so that, during a mass assessment,
  // concurrent records requesting the same engine/region share one lookup.
  const cacheKey = `${region}:${databaseEngine}`;

  // Project the (region, engine) spec map down to just the requested classes.
  // Classes absent from EC2 and the pricing fallback are simply omitted, as
  // callers expect (they filter on presence).
  const project = (
    source: Map<
      string,
      { vCPU: number; memoryGiB: number; networkGbps: number }
    >,
  ) => {
    const result = new Map<
      string,
      { vCPU: number; memoryGiB: number; networkGbps: number }
    >();
    for (const ic of instanceClasses) {
      const spec = source.get(ic);
      if (spec) result.set(ic, spec);
    }
    return result;
  };

  const cachedPromise = ec2SpecsCache.get(cacheKey);
  if (cachedPromise) {
    const cached = await cachedPromise;
    const missing = instanceClasses.filter((ic) => !cached.has(ic));
    if (missing.length === 0) {
      console.log(
        `Using cached EC2 specs for ${instanceClasses.length} instances`,
      );
      return project(cached);
    }
    // Fetch only the missing classes and merge them into the cached map so the
    // per-(region, engine) cache grows monotonically instead of being replaced
    // (replacing would drop already-fetched classes and force re-fetches).
    const mergedPromise = fetchEC2Specs(region, missing, databaseEngine).then(
      (fetched) => new Map([...cached, ...fetched]),
    );
    ec2SpecsCache.set(cacheKey, mergedPromise);
    // On failure, restore the already-resolved prior cache as a known-good
    // snapshot (not `cachedPromise`, which in a chain of concurrent merges may
    // itself later be replaced and reject) so the entry never becomes a
    // permanently-rejected promise and a later call retries the missing classes.
    const restore = Promise.resolve(cached);
    mergedPromise.catch(() => {
      if (ec2SpecsCache.get(cacheKey) === mergedPromise)
        ec2SpecsCache.set(cacheKey, restore);
    });
    return project(await mergedPromise);
  }

  const promise = fetchEC2Specs(region, instanceClasses, databaseEngine);
  ec2SpecsCache.set(cacheKey, promise);
  // Evict on failure so a later call retries rather than caching a rejection.
  promise.catch(() => {
    if (ec2SpecsCache.get(cacheKey) === promise) ec2SpecsCache.delete(cacheKey);
  });
  return project(await promise);
}

async function fetchEC2Specs(
  region: string,
  instanceClasses: string[],
  databaseEngine: 'Oracle' | 'SQL Server',
) {
  const ec2Client = getEc2Client(region);

  // Filter out RDS-specific optimized instances (tpc variants)
  const standardInstances = instanceClasses.filter(
    (ic) => !ic.includes('.tpc'),
  );
  const optimizedInstances = instanceClasses.filter((ic) =>
    ic.includes('.tpc'),
  );

  // Convert db.* to EC2 instance types
  const ec2Types = standardInstances.map((ic) => ic.replace('db.', ''));

  // Batch in groups of 100
  const specs = new Map<
    string,
    { vCPU: number; memoryGiB: number; networkGbps: number }
  >();

  for (let i = 0; i < ec2Types.length; i += 100) {
    const batch = ec2Types.slice(i, i + 100);

    try {
      const command = new ec2.DescribeInstanceTypesCommand({
        InstanceTypes: batch as ec2._InstanceType[],
      });
      const response = await ec2Client.send(command);

      for (const type of response.InstanceTypes || []) {
        if (type.InstanceType) {
          specs.set(`db.${type.InstanceType}`, {
            vCPU: type.VCpuInfo?.DefaultVCpus || 0,
            memoryGiB: Math.round((type.MemoryInfo?.SizeInMiB || 0) / 1024),
            networkGbps: parseNetworkPerformance(
              type.NetworkInfo?.NetworkPerformance,
            ),
          });
        }
      }
    } catch (error: any) {
      if (error?.name === 'InvalidInstanceType' && batch.length > 1) {
        // One or more types in the batch don't exist in EC2 (e.g. RDS-only
        // families). Retry each type individually so valid ones still get
        // their EC2 specs; the invalid ones will be silently skipped and
        // resolved later via the pricing API fallback.
        console.warn(
          `Batch EC2 lookup failed due to invalid instance type(s), retrying individually for ${batch.length} types...`,
        );
        for (const instanceType of batch) {
          try {
            const singleResponse = await ec2Client.send(
              new ec2.DescribeInstanceTypesCommand({
                InstanceTypes: [instanceType as ec2._InstanceType],
              }),
            );
            for (const type of singleResponse.InstanceTypes || []) {
              if (type.InstanceType) {
                specs.set(`db.${type.InstanceType}`, {
                  vCPU: type.VCpuInfo?.DefaultVCpus || 0,
                  memoryGiB: Math.round(
                    (type.MemoryInfo?.SizeInMiB || 0) / 1024,
                  ),
                  networkGbps: parseNetworkPerformance(
                    type.NetworkInfo?.NetworkPerformance,
                  ),
                });
              }
            }
          } catch {
            // Not an EC2 instance type — will be resolved by the pricing fallback
          }
        }
      } else {
        console.warn(`Failed to fetch EC2 specs for batch:`, error);
      }
    }
  }

  // Handle optimized instances by deriving from base instance
  for (const optimized of optimizedInstances) {
    // Extract base instance: db.r5.large.tpc1.mem2x -> db.r5.large
    const baseInstance = optimized.split('.').slice(0, 3).join('.');
    const baseSpecs = specs.get(baseInstance);

    if (baseSpecs) {
      // Parse memory multiplier: tpc1.mem2x -> 2x, tpc2.mem4x -> 4x
      const memMatch = optimized.match(/mem(\d+)x/);
      const memMultiplier = memMatch ? parseInt(memMatch[1]) : 1;

      specs.set(optimized, {
        vCPU: baseSpecs.vCPU,
        memoryGiB: baseSpecs.memoryGiB * memMultiplier,
        networkGbps: baseSpecs.networkGbps,
      });
    }
  }

  // Fallback for any instance still missing (e.g. RDS-only families like x2m,
  // x2iedn, r5b that have no EC2 equivalent). Use the pricing dataset which
  // covers all RDS-orderable instances and is already cached.
  for (const ic of instanceClasses) {
    if (specs.has(ic)) continue;
    const pricingSpecs = await getInstanceSpecsFromPricing(
      region,
      ic,
      databaseEngine,
    );
    if (pricingSpecs) {
      specs.set(ic, { ...pricingSpecs, networkGbps: 0 });
    }
  }

  // Override vCPU/memory with the engine-specific pricing values. The EC2
  // `DescribeInstanceTypes` API returns the raw instance's core count, but RDS
  // for SQL Server uses an optimized ("half-core") configuration, so the same
  // class reports fewer vCPUs under SQL Server than under Oracle. We keep the
  // EC2-derived network performance (not published per engine in pricing) but
  // trust the pricing dataset for the engine-correct vCPU/memory.
  const engineSpecs = await getInstanceSpecsMapFromPricing(
    region,
    databaseEngine,
  );
  for (const [ic, spec] of specs) {
    const engineSpec = engineSpecs.get(ic);
    if (engineSpec) {
      spec.vCPU = engineSpec.vCPU;
      spec.memoryGiB = engineSpec.memoryGiB;
    }
  }

  console.log(`Cached EC2 specs for ${specs.size} instances in ${region}`);

  return specs;
}

/**
 * Map an RDS engine string to the `databaseEdition` value used in the pricing
 * dataset (and the OCPU license-fee dataset). Returns undefined for non-SQL
 * Server engines or unknown editions.
 */
function sqlServerEditionFromEngine(engine: string): string | undefined {
  const e = engine.toLowerCase();
  if (e.includes('sqlserver-ee')) return 'Enterprise';
  if (e.includes('sqlserver-se')) return 'Standard';
  if (e.includes('sqlserver-web')) return 'Web';
  if (e.includes('sqlserver-ex')) return 'Express';
  return undefined;
}

/**
 * Compute the separately-billed Windows + SQL Server license fee for an
 * unbundled SQL Server instance.
 *
 * Unbundled, license-included SQL Server instances (newer-generation families)
 * price compute only in the instance hour; the OS and SQL Server licenses are
 * billed per vCPU-hour via the `AmazonRDSOCPULicenseFees` offer. This mirrors
 * the AWS console's "Windows License Price" + "SQL Server License Price"
 * columns. Returns undefined when no license should be added (rates missing,
 * vCPU unknown, etc.).
 *
 * Exported for unit testing of the license-fee arithmetic in isolation.
 */
export async function computeLicensePricing(
  region: string,
  databaseEdition: string,
  vcpu: number | undefined,
  instanceMultiplier: number,
  opts: {
    /**
     * Whether AWS bills a SQL Server license for this row. False for the
     * own-media models — BYOM (the customer supplies the license under Software
     * Assurance) and the Developer editions (the license is free).
     *
     * Stated by the caller rather than inferred from the dataset having no
     * SQL Server rate under the edition key. The inference held only while the
     * key was a BYOM/Developer one: an edition with no entry in
     * `BYOM_OCPU_LICENSE_EDITIONS` (Web or Express on "Bring your own media",
     * or anything unexpected in the dataset) fell back to the plain edition
     * key, which carries the **License Included** rates — so a BYOM estimate
     * silently gained a SQL Server fee, with the 4-vCPU minimum, that the
     * customer is already paying themselves.
     */
    billSqlServerLicense?: boolean;
  } = {},
): Promise<RdsLicensePricing | undefined> {
  if (!vcpu || vcpu <= 0) return undefined;

  const rates = await getOcpuLicenseRates(region, databaseEdition);
  const windowsRate = rates.windowsPerVCpuHourUSD ?? 0;
  // Windows is billed either way: under BYOM the customer brings the SQL Server
  // license, not the operating system.
  const sqlServerRate =
    opts.billSqlServerLicense === false
      ? 0
      : (rates.sqlServerPerVCpuHourUSD ?? 0);
  if (windowsRate === 0 && sqlServerRate === 0) return undefined;

  // Windows OS is licensed on actual vCPU; SQL Server enforces a per-core
  // minimum. Multi-AZ doubles the Windows OS license (one per instance), but
  // the SQL Server license is billed once regardless of deployment option, so
  // it stays at the single-instance price.
  //
  // When AWS publishes no SQL Server rate for the edition the engine license is
  // not AWS-billed at all — BYOM (customer-supplied media under Software
  // Assurance) and the Developer editions (free licence). Report zero billable
  // SQL Server vCPU in that case rather than the 4-vCPU floor, so the breakdown
  // does not imply a charge that was never made.
  const windowsBillableVCpu = vcpu * instanceMultiplier;
  const sqlServerBillableVCpu =
    sqlServerRate === 0 ? 0 : Math.max(vcpu, SQL_SERVER_MIN_LICENSED_VCPU);

  const windowsHourlyUSD = windowsRate * windowsBillableVCpu;
  const sqlServerHourlyUSD = sqlServerRate * sqlServerBillableVCpu;

  return {
    windowsPerVCpuHourUSD: windowsRate,
    sqlServerPerVCpuHourUSD: sqlServerRate,
    windowsBillableVCpu,
    sqlServerBillableVCpu,
    windowsHourlyUSD,
    sqlServerHourlyUSD,
    totalHourlyUSD: windowsHourlyUSD + sqlServerHourlyUSD,
  };
}

/**
 * Fetch all pricing (on-demand + reserved) for a given RDS instance class.
 * Makes a single API call and extracts:
 * - On-demand hourly rate
 * - 1-year full upfront (upfront fee + hourly rate)
 * - 3-year full upfront (upfront fee + hourly rate)
 * - 3-year partial upfront (upfront fee + hourly rate)
 *
 * For unbundled SQL Server (license-included) instances, also resolves the
 * separately-billed Windows + SQL Server license fee from the OCPU license
 * dataset and attaches it as `licensePricing`.
 *
 * When `customMediaType` is provided the engine is an RDS Custom engine and the
 * dedicated RDS Custom SKUs are selected (by `deploymentModel: "Custom"` +
 * `engineMediaType`) instead of the regular RDS SKUs. RDS Custom SKUs report
 * `licenseModel: "NA"`, so they can only be matched this way, and they carry a
 * materially different (Custom-specific) price. When it is omitted the regular
 * RDS SKUs are selected by `licenseModel` and any Custom SKU is excluded.
 *
 * Exported for unit testing of the pricing-assembly logic in isolation.
 */
export async function getInstancePricing(
  region: string,
  instanceClass: string,
  engine: string,
  licenseModel?: string,
  storageType?: StorageType,
  deploymentOption?: string,
  customMediaType?: 'AWS-provided' | 'Customer-provided',
  sourceEdition?: SqlServerEdition,
  developerPricingEdition?: string,
): Promise<RdsInstancePricing | undefined> {
  try {
    const pricing = await getPricingMap(region);

    if (!pricing) {
      return undefined;
    }

    const databaseEngine = engineToDatabaseEngine(engine);

    // Developer Edition is priced from its own compute-only SKUs. AWS publishes
    // these under two different shapes, so the edition is resolved first and the
    // SKU shape follows from it (see DEVELOPER_PRICING_EDITIONS):
    //  - 'Developer' (2019/2022, RDS Custom fleet): deploymentModel 'Custom' +
    //    engineMediaType 'Customer-provided', licenseModel 'NA'.
    //  - 'Enterprise Developer' / 'Standard Developer' (2025): regular RDS SKUs
    //    with licenseModel 'Bring your own media'.
    const isDeveloper = sourceEdition === 'developer-edition';
    const sqlEdition = isDeveloper
      ? (developerPricingEdition ?? DEVELOPER_PRICING_EDITIONS.legacy)
      : sqlServerEditionFromEngine(engine);
    const isCustomDeveloper =
      isDeveloper && sqlEdition === DEVELOPER_PRICING_EDITIONS.legacy;
    const effectiveMediaType = isCustomDeveloper
      ? 'Customer-provided'
      : customMediaType;

    const items = Array.from(pricing.values()).filter((item) => {
      if (
        item.instanceType !== instanceClass ||
        item.databaseEngine !== databaseEngine
      ) {
        return false;
      }
      // RDS Custom (and RDS Custom-hosted Developer) SKUs carry licenseModel
      // "NA" and are matched by media type instead of licenseModel.
      if (effectiveMediaType) {
        return (
          item.deploymentModel === 'Custom' &&
          item.engineMediaType === effectiveMediaType
        );
      }
      // The 2025 Developer editions are regular RDS SKUs, identified by their
      // own databaseEdition rather than the caller's licenseModel.
      if (isDeveloper) {
        return (
          item.deploymentModel !== 'Custom' &&
          item.databaseEdition === sqlEdition
        );
      }
      // Regular RDS: match by licenseModel and never fall through to a Custom
      // SKU (whose price differs and whose licenseModel is "NA").
      if (item.deploymentModel === 'Custom') return false;
      if (item.licenseModel !== licenseModel) return false;
      // For SQL Server, pin the edition too. "Bring your own media" is shared
      // by the BYOM rows of the requested edition AND by the Developer editions
      // ('Enterprise Developer' / 'Standard Developer'), which are priced from
      // their own SKUs; matching on licenseModel alone would let a Developer row
      // represent a Standard/Enterprise BYOM recommendation.
      if (databaseEngine === 'SQL Server' && sqlEdition) {
        return item.databaseEdition === sqlEdition;
      }
      return true;
    });

    if (items.length === 0) {
      return undefined;
    }

    // A single instance class + engine + license model can still map to
    // multiple SKUs (different editions and deployment options). The
    // deployment multiplier below is applied manually, so prefer the Single-AZ
    // SKU for the requested SQL Server edition; fall back to the first item to
    // preserve the previous behaviour (e.g. Oracle, or when no edition match).
    //
    // Within each of those preference levels, a running-instance row beats an
    // `UnusedBox` one: the two match on everything selected by here and carry
    // the same hourly price, but `UnusedBox` omits `unbundledLicensing`, so
    // choosing it makes an unbundled instance look bundled (see
    // `isUnusedCapacityPrice`).
    //
    // The running/unused preference is applied PER LEVEL rather than by
    // filtering the unused rows out up front. Filtering first would rank "any
    // running row" above "the Single-AZ row for the right edition", so a class
    // whose Single-AZ+edition row is UnusedBox-only could be priced from a
    // Multi-AZ running row instead — which the manual multiplier below would
    // then double, overstating the price. (No class is shaped that way in
    // us-east-1 or ap-southeast-2 today, but the ordering of this very lookup
    // is what caused the bug this guards against.)
    //
    // `UnusedBox` stays a last resort rather than being excluded outright:
    // some classes publish nothing else (SQL Server "Bring your own media"
    // Single-AZ — 114 such groups in us-east-1, 90 in ap-southeast-2), and
    // dropping those would leave them with no price at all instead of today's
    // compute-only estimate.
    //
    // A second duplicate shape is broken on the same principle: AWS publishes
    // two rows per (class, edition, licenseModel, deployment) at the same
    // price, one carrying `unbundledLicensing` + `vcpu` and one carrying
    // neither (an older SKU shape). The separately-billed Windows / SQL Server
    // license is only derivable from the former, so picking the bare row would
    // silently drop it from the estimate.
    //
    // Both ties are therefore broken on how much the row still tells us, with
    // the running/unused distinction taking precedence: an `UnusedBox` row
    // omits `unbundledLicensing` anyway, so preferring a row that carries it
    // only ever chooses between rows of equal standing.
    const carriesLicensing = (item: RdsInstancePrice): boolean =>
      item.unbundledLicensing !== undefined && Boolean(item.vcpu);

    const preferRunning = (
      matches: (item: RdsInstancePrice) => boolean,
    ): RdsInstancePrice | undefined => {
      const level = items.filter(matches);
      const running = level.filter((item) => !isUnusedCapacityPrice(item));
      return (
        running.find(carriesLicensing) ??
        running[0] ??
        level.find(carriesLicensing) ??
        level[0]
      );
    };

    const matchesEdition = (item: RdsInstancePrice): boolean =>
      !sqlEdition || item.databaseEdition === sqlEdition;

    const baseItem =
      preferRunning(
        (item) => item.deploymentOption === 'Single-AZ' && matchesEdition(item),
      ) ??
      preferRunning(matchesEdition) ??
      preferRunning(() => true) ??
      // `items` is non-empty by here, so this only satisfies the compiler.
      items[0];

    // Look up dynamic storage pricing based on region, storage type, and engine
    let storagePricing = undefined;
    if (storageType) {
      const resolvedDeployment = deploymentOption || 'Single-AZ';
      storagePricing = await getStoragePricing(
        region,
        storageType,
        databaseEngine,
        resolvedDeployment,
      );
    }

    const isMultiAZ = deploymentOption === 'Multi-AZ';
    const instanceMultiplier = isMultiAZ ? 2 : 1;

    // For unbundled SQL Server instances the instance hour is compute-only, so
    // the separately-billed license fee must be added on top. Three cases:
    //  - License Included → Windows + SQL Server, both per vCPU-hour;
    //  - BYOM → Windows ONLY. The customer supplies the SQL Server media under
    //    License Mobility / Software Assurance, so AWS publishes a Windows rate
    //    under 'Enterprise - BYOM' / 'Standard - BYOM' and no SQL Server rate.
    //    The compute rate itself is identical to the License Included unbundled
    //    rate, so the SQL Server fee is exactly what BYOM saves — omitting the
    //    Windows charge here would under-report the true cost;
    //  - the 2025 Developer editions, also unbundled "Bring your own media":
    //    Windows rate published under 'Enterprise Developer'/'Standard
    //    Developer', no SQL Server rate (the Developer license is free).
    const isByom =
      baseItem.licenseModel === 'Bring your own media' && !isDeveloper;
    let licensePricing: RdsLicensePricing | undefined;
    if (
      databaseEngine === 'SQL Server' &&
      baseItem.unbundledLicensing === true &&
      (baseItem.licenseModel === 'License included' || isByom || isDeveloper) &&
      sqlEdition
    ) {
      licensePricing = await computeLicensePricing(
        region,
        isByom
          ? (BYOM_OCPU_LICENSE_EDITIONS[sqlEdition] ?? sqlEdition)
          : sqlEdition,
        baseItem.vcpu,
        instanceMultiplier,
        // The own-media models bill no SQL Server license. Said explicitly
        // because the edition-key fallback above can land on a License
        // Included key (an edition with no BYOM mapping), whose published
        // SQL Server rate would otherwise be charged on a BYOM row.
        { billSqlServerLicense: !isByom && !isDeveloper },
      );
    }

    // RDS Database Savings Plan rate (compute/instance price only, 1yr No
    // Upfront). The plan applies ONLY to unbundled prices and ONLY to the
    // instance cost, so it is resolved only when:
    //   - the price row is not a bundled license-included rate (see
    //     `isSavingsPlanEligible`) — a bundled rate has the license fused into
    //     the instance hour with no separable compute price to discount; and
    //   - the engine is regular RDS, not RDS Custom (`customMediaType`), which
    //     is priced from its own dedicated SKUs and is out of Database SP scope.
    // The SP rate is scaled by the deployment multiplier to match the doubled
    // On-Demand / RI figures for Multi-AZ. For unbundled SQL Server the
    // separately billed Windows + SQL Server license (`licensePricing`) is NOT
    // discounted and is added on top of the SP compute rate downstream.
    let savingsPlanHourlyUSD: number | undefined;
    const savingsPlanEligible =
      !customMediaType &&
      isSavingsPlanEligible(baseItem.licenseModel, baseItem.unbundledLicensing);
    let savingsPlanUnavailableReason: SavingsPlanLoadError | undefined;
    if (savingsPlanEligible) {
      const spRate = await getSavingsPlanRateForInstance(
        region,
        databaseEngine,
        instanceClass,
      );
      if (spRate) {
        savingsPlanHourlyUSD = spRate.rateHourlyUSD * instanceMultiplier;
      } else {
        // No rate resolved. Distinguish "the API could not be queried" (e.g.
        // missing savingsplans:DescribeSavingsPlansOfferingRates permission —
        // an AccessDeniedException) from "no rate is published for this
        // instance", so the assessment trail can explain which it was rather
        // than silently omitting the Savings Plan scenario.
        savingsPlanUnavailableReason = await getSavingsPlanLoadError(region);
      }
    }

    return {
      licenseModel: baseItem.licenseModel || 'License included',
      unbundledLicensing: baseItem.unbundledLicensing,
      licensePricing,
      onDemandHourlyUSD: (baseItem.onDemandHourlyUSD || 0) * instanceMultiplier,
      savingsPlanHourlyUSD,
      savingsPlanEligible,
      savingsPlanUnavailableReason,
      ri1yrFullUpfront: (() => {
        const ri = baseItem.reserved.find(
          (r) =>
            r.leaseContractLength === '1yr' &&
            r.purchaseOption === 'All Upfront',
        );
        if (!ri) return undefined;
        return {
          ...ri,
          upfrontUSD: ri.upfrontUSD * instanceMultiplier,
          hourlyUSD: ri.hourlyUSD * instanceMultiplier,
        };
      })(),
      ri3yrFullUpfront: (() => {
        const ri = baseItem.reserved.find(
          (r) =>
            r.leaseContractLength === '3yr' &&
            r.purchaseOption === 'All Upfront',
        );
        if (!ri) return undefined;
        return {
          ...ri,
          upfrontUSD: ri.upfrontUSD * instanceMultiplier,
          hourlyUSD: ri.hourlyUSD * instanceMultiplier,
        };
      })(),
      ri3yrPartialUpfront: (() => {
        const ri = baseItem.reserved.find(
          (r) =>
            r.leaseContractLength === '3yr' &&
            r.purchaseOption === 'Partial Upfront',
        );
        if (!ri) return undefined;
        return {
          ...ri,
          upfrontUSD: ri.upfrontUSD * instanceMultiplier,
          hourlyUSD: ri.hourlyUSD * instanceMultiplier,
        };
      })(),
      storagePricing,
    };
  } catch (error) {
    console.log(`Failed to fetch pricing for ${instanceClass}:`, error);
  }

  return undefined;
}

/**
 * Select the best instance from a list of candidates based on the
 * optimiseForLicense strategy and log the decision to the event trail.
 *
 * Strategies:
 * - optimiseForLicense=true: pick the instance with the lowest vCPU first,
 *   then the lowest cost as a tiebreaker.
 * - optimiseForLicense=false (default): pick the instance with the lowest
 *   cost first, then the lowest vCPU as a tiebreaker.
 */
export function selectBestInstance(
  instanceTypes: RdsInstanceSpec[],
  optimiseForLicense: boolean,
  eventTrail: string[],
): RdsInstanceSpec {
  if (instanceTypes.length === 0) {
    throw new Error(
      'selectBestInstance called with an empty instanceTypes array',
    );
  }

  const sorted = [...instanceTypes].sort((a, b) => {
    if (optimiseForLicense) {
      // Primary: lowest vCPU; Secondary: lowest cost
      const vcpuDiff = a.vCPU - b.vCPU;
      if (vcpuDiff !== 0) return vcpuDiff;
      return (
        (a.pricing?.onDemandHourlyUSD ?? 0.0) -
        (b.pricing?.onDemandHourlyUSD ?? 0.0)
      );
    } else {
      // Primary: lowest cost; Secondary: lowest vCPU
      const costDiff =
        (a.pricing?.onDemandHourlyUSD ?? 0.0) -
        (b.pricing?.onDemandHourlyUSD ?? 0.0);
      if (costDiff !== 0) return costDiff;
      return a.vCPU - b.vCPU;
    }
  });

  const selected = sorted[0];

  eventTrail.push(
    `Instance selection strategy: ${optimiseForLicense ? 'optimise for license (lowest vCPU, then lowest cost)' : 'optimise for cost (lowest cost, then lowest vCPU)'}`,
  );
  eventTrail.push(
    `Instance selected based on criteria is: ${selected.instanceType} with vCPU ${selected.vCPU}, memory ${selected.memoryGiB} GB`,
  );

  return selected;
}
