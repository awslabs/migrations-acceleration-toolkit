/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Resolve the AWS Pricing Calculator's own endpoints and per-service form schema at
 * runtime, instead of relying solely on hardcoded values. The calculator SPA
 * bootstraps from a public config JSON that declares its endpoints, and each
 * service publishes a form-data JSON that carries the schema `version` and the
 * gp3/io input bounds. Reading those makes the integration self-heal when AWS moves
 * an endpoint, bumps a form version, or changes storage bounds.
 *
 * Everything here has a hardcoded fallback (the last-known-good values) and never
 * throws — a fetch/parse failure degrades to the fallback so link generation keeps
 * working. Results are cached with a short TTL so we hit the network at most once
 * per window.
 *
 * NOTE: fetching these PUBLIC config files sends no customer data, so doing it from
 * the engine backend does not cross the "MAT servers never send sizing to
 * calculator.aws" boundary — the actual `saveAs` POST still happens in the browser.
 */

/** Public runtime config the calculator SPA bootstraps from. */
const CALCULATOR_CONFIG_URL =
  'https://calculator.aws/FrontEndUI/prod-us-east-1.json';

/** Last-known-good fallbacks (kept in sync with the values the config returns). */
const FALLBACK = {
  saveAsEndpoint: 'https://dnd5zrqcec4or.cloudfront.net/Prod/v2/saveAs',
  serviceDefinitionDomain: 'https://d1qsjq9pzbk1k6.cloudfront.net',
} as const;

/** Per-engine calculator service identity + last-known-good form schema. */
export interface ServiceSchema {
  slug: string;
  serviceCode: string;
  serviceName: string;
  /** literally "rdsForOracle" for BOTH services on the live site — kept verbatim. */
  estimateFor: string;
  version: string;
  hasUnbundledLicensing: boolean;
  hasOptimizeCpu: boolean;
  gp3IopsMin: number;
  gp3IopsMax: number;
  gp3ThroughputMin: number;
  gp3ThroughputMax: number;
  ioIopsMin: number;
  ioIopsMax: number;
}

export type EngineKey = 'oracle' | 'sqlserver';

/** Fallback service schemas (captured SQL Server v0.0.134 / Oracle v0.0.88). */
const FALLBACK_SCHEMA: Record<EngineKey, ServiceSchema> = {
  sqlserver: {
    slug: 'RDSSQLServer',
    serviceCode: 'amazonRDSForSQLServer',
    serviceName: 'Amazon RDS for SQL server',
    estimateFor: 'rdsForOracle',
    version: '0.0.134',
    hasUnbundledLicensing: true,
    hasOptimizeCpu: true,
    gp3IopsMin: 3000,
    gp3IopsMax: 16000,
    gp3ThroughputMin: 125,
    gp3ThroughputMax: 1000,
    ioIopsMin: 1000,
    ioIopsMax: 256000,
  },
  oracle: {
    slug: 'amazonRDSOracle',
    serviceCode: 'amazonRdsForOracle',
    serviceName: 'Amazon RDS for Oracle',
    estimateFor: 'rdsForOracle',
    version: '0.0.88',
    hasUnbundledLicensing: false,
    hasOptimizeCpu: false,
    gp3IopsMin: 12000,
    gp3IopsMax: 64000,
    gp3ThroughputMin: 500,
    gp3ThroughputMax: 4000,
    ioIopsMin: 1000,
    ioIopsMax: 256000,
  },
};

/** Fully resolved calculator config used by the estimate builder + tRPC query. */
export interface ResolvedCalculatorConfig {
  saveAsEndpoint: string;
  schema: Record<EngineKey, ServiceSchema>;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
let cache: { value: ResolvedCalculatorConfig; expiresAt: number } | undefined;

async function fetchJson(url: string): Promise<unknown | undefined> {
  try {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Pull the `saveAs` endpoint + service-definition domain from the SPA config. */
function readEndpoints(cfg: unknown): {
  saveAsEndpoint: string;
  serviceDefinitionDomain: string;
} {
  const resources = (
    cfg as { CONTENT?: { RESOURCES?: Record<string, unknown> } } | undefined
  )?.CONTENT?.RESOURCES;
  const saveAs = resources?.SAVE_ESTIMATES_API;
  const domain = resources?.SERVICE_DEFINITION_DOMAIN_URL;
  return {
    saveAsEndpoint:
      typeof saveAs === 'string' && saveAs.startsWith('https://')
        ? saveAs
        : FALLBACK.saveAsEndpoint,
    serviceDefinitionDomain:
      typeof domain === 'string' && domain.startsWith('https://')
        ? domain
        : FALLBACK.serviceDefinitionDomain,
  };
}

/**
 * Overlay a service's live form-data (schema `version` + gp3/io bounds) onto its
 * fallback schema. Missing/invalid fields keep the fallback value.
 */
function mergeServiceSchema(
  base: ServiceSchema,
  formData: unknown,
): ServiceSchema {
  if (typeof formData !== 'object' || formData === null) return base;
  const fd = formData as { version?: unknown };
  const merged: ServiceSchema = { ...base };
  if (typeof fd.version === 'string' && fd.version.length > 0) {
    merged.version = fd.version;
  }

  // Walk the form-data tree for the storage input components and read their bounds.
  const bounds: Record<string, { min?: number; max?: number }> = {};
  const walk = (o: unknown): void => {
    if (Array.isArray(o)) {
      o.forEach(walk);
    } else if (o && typeof o === 'object') {
      const node = o as Record<string, unknown>;
      const id = node.id;
      if (
        node.type === 'input' &&
        typeof id === 'string' &&
        [
          'gp3Iops',
          'gp3Throughput',
          'provisioningIOPS',
          'provisionedIOPSIO2',
        ].includes(id)
      ) {
        const v = node.validations as
          | { minValue?: unknown; maxValue?: unknown }
          | undefined;
        bounds[id] = {
          min: typeof v?.minValue === 'number' ? v.minValue : undefined,
          max: typeof v?.maxValue === 'number' ? v.maxValue : undefined,
        };
      }
      Object.values(node).forEach(walk);
    }
  };
  walk(formData);

  if (bounds.gp3Iops?.min !== undefined) merged.gp3IopsMin = bounds.gp3Iops.min;
  if (bounds.gp3Iops?.max !== undefined) merged.gp3IopsMax = bounds.gp3Iops.max;
  if (bounds.gp3Throughput?.min !== undefined)
    merged.gp3ThroughputMin = bounds.gp3Throughput.min;
  if (bounds.gp3Throughput?.max !== undefined)
    merged.gp3ThroughputMax = bounds.gp3Throughput.max;
  // io1/io2 share bounds; take whichever the form exposes.
  const ioMin = bounds.provisioningIOPS?.min ?? bounds.provisionedIOPSIO2?.min;
  const ioMax = bounds.provisioningIOPS?.max ?? bounds.provisionedIOPSIO2?.max;
  if (ioMin !== undefined) merged.ioIopsMin = ioMin;
  if (ioMax !== undefined) merged.ioIopsMax = ioMax;

  return merged;
}

/**
 * Resolve the calculator config (endpoint + per-engine schema), preferring the
 * calculator's own published files and falling back to last-known-good values.
 * Cached for {@link CACHE_TTL_MS}. Never throws.
 *
 * `nowMs` is injectable for testing the cache; defaults to `Date.now()`.
 */
export async function resolveCalculatorConfig(
  nowMs: number = Date.now(),
): Promise<ResolvedCalculatorConfig> {
  if (cache && cache.expiresAt > nowMs) return cache.value;

  const cfg = await fetchJson(CALCULATOR_CONFIG_URL);
  const { saveAsEndpoint, serviceDefinitionDomain } = readEndpoints(cfg);

  // Fetch each engine's form-data in parallel to refresh version + bounds.
  const [ssForm, orForm] = await Promise.all([
    fetchJson(
      `${serviceDefinitionDomain}/data/${FALLBACK_SCHEMA.sqlserver.serviceCode}/en_US.json`,
    ),
    fetchJson(
      `${serviceDefinitionDomain}/data/${FALLBACK_SCHEMA.oracle.serviceCode}/en_US.json`,
    ),
  ]);

  const value: ResolvedCalculatorConfig = {
    saveAsEndpoint,
    schema: {
      sqlserver: mergeServiceSchema(FALLBACK_SCHEMA.sqlserver, ssForm),
      oracle: mergeServiceSchema(FALLBACK_SCHEMA.oracle, orForm),
    },
  };

  cache = { value, expiresAt: nowMs + CACHE_TTL_MS };
  return value;
}

/** The last-known-good config, with no network access. Used as a sync default. */
export function fallbackCalculatorConfig(): ResolvedCalculatorConfig {
  return {
    saveAsEndpoint: FALLBACK.saveAsEndpoint,
    schema: {
      sqlserver: { ...FALLBACK_SCHEMA.sqlserver },
      oracle: { ...FALLBACK_SCHEMA.oracle },
    },
  };
}

// ─── Unbundled-licensing support (SQL Server) ────────────────────────────────
//
// The calculator's "Unbundled Licensing = TRUE" is only valid for the newer RDS
// SQL Server instance families that offer separately-billed licensing. Older
// families are FALSE-only. Sending TRUE for a FALSE-only instance makes the
// calculator reject the field ("'TRUE' is not supported with the other selected
// inputs"). The authoritative per-region list lives in the calculator's own
// aggregations file; we read it and cache it, with a family-based fallback.

/** Instance families the calculator prices with Unbundled Licensing = TRUE. */
const FALLBACK_UNBUNDLED_FAMILIES = new Set([
  'm7i',
  'm8a',
  'm8i',
  'r7i',
  'r8a',
  'r8i',
  'x2m',
]);

const unbundledCache = new Map<
  string,
  { types: Set<string>; expiresAt: number }
>();

function instanceFamily(instanceType: string): string {
  // db.r7i.large → r7i
  const parts = instanceType.split('.');
  return parts.length >= 2 ? parts[1] : instanceType;
}

/**
 * The set of SQL Server instance types the calculator supports with
 * Unbundled Licensing = TRUE in the given region (License Included). Fetched from
 * the calculator's aggregations file and cached per region; on any failure returns
 * an empty set (the caller then falls back to the family heuristic).
 */
async function fetchUnbundledTrueInstanceTypes(
  regionDisplayName: string,
  nowMs: number,
): Promise<Set<string>> {
  const cached = unbundledCache.get(regionDisplayName);
  if (cached && cached.expiresAt > nowMs) return cached.types;

  const url = `https://calculator.aws/pricing/2.0/meteredUnitMaps/rds/USD/current/rds-sqlserver-calc/${encodeURIComponent(
    regionDisplayName,
  )}/primary-selector-aggregations.json`;
  const types = new Set<string>();
  const data = (await fetchJson(url)) as
    | { aggregations?: Array<{ selectors?: Record<string, string> }> }
    | undefined;
  for (const agg of data?.aggregations ?? []) {
    const s = agg.selectors ?? {};
    if (
      s['License Model'] === 'License included' &&
      s['Unbundled Licensing'] === 'TRUE' &&
      typeof s['Instance Type'] === 'string'
    ) {
      types.add(s['Instance Type']);
    }
  }
  // Cache even an empty result briefly to avoid hammering on a bad region, but
  // only treat a non-empty result as authoritative (see resolveUnbundledLicensing).
  unbundledCache.set(regionDisplayName, {
    types,
    expiresAt: nowMs + CACHE_TTL_MS,
  });
  return types;
}

/**
 * Decide the calculator's "Unbundled Licensing" value for a recommended SQL Server
 * instance. Only returns TRUE when the assessment marked the instance unbundled
 * AND the calculator actually offers TRUE for that instance type in that region —
 * otherwise FALSE (always valid), so the estimate never errors on load.
 *
 * `regionDisplayName` is the calculator's region display name (e.g. "US East
 * (Ohio)"). Falls back to a family allowlist when the aggregations can't be read.
 * Never throws.
 */
export async function resolveUnbundledLicensing(
  assessmentUnbundled: boolean,
  instanceType: string | undefined,
  regionDisplayName: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!assessmentUnbundled || !instanceType) return false;
  try {
    const supported = await fetchUnbundledTrueInstanceTypes(
      regionDisplayName,
      nowMs,
    );
    if (supported.size > 0) return supported.has(instanceType);
  } catch {
    // fall through to the family heuristic
  }
  // Aggregations unavailable — approve TRUE only for known unbundled families.
  return FALLBACK_UNBUNDLED_FAMILIES.has(instanceFamily(instanceType));
}

/** Reset the module caches (test helper). */
export function __resetCalculatorConfigCache(): void {
  cache = undefined;
  unbundledCache.clear();
}
