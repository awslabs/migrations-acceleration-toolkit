/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * End-to-end assessment tests for SQL Server BYOM on regular Amazon RDS:
 * the platform/license split, the pricing license type sizing is run with,
 * decision-tree step 4 (the instance-family gate and its License Included
 * fallback), manual license-model overrides, and that RDS Custom BYOM still
 * routes to the RDS Custom migration strategies.
 */
import type {
  RdsInstanceSpec,
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function candidate(
  instanceType: string,
  vCPU: number,
  onDemandHourlyUSD: number,
): RdsInstanceSpec {
  return {
    instanceType,
    vCPU,
    memoryGiB: vCPU * 8,
    storageOptions: [
      {
        storageType: 'gp3',
        maxStorageGiB: 16000,
        maxIops: 256000,
        maxThroughputMBps: 4000,
        supportsAdditionalStorageVolumes: false,
      },
    ],
    pricing: { onDemandHourlyUSD, licenseModel: 'Bring your own media' },
  };
}

/** BYOM-eligible classes (the newer unbundled families). */
const byomPool = [candidate('db.m7i.xlarge', 4, 0.356)];
/** License Included is orderable on every family, including older ones. */
const liPool = [candidate('db.m5.xlarge', 4, 0.4)];

const filterInstanceTypes = vi.fn(
  async (criteria: { licenseType: string }): Promise<RdsInstanceSpec[]> =>
    criteria.licenseType === 'rds-byom' ? byomPool : liPool,
);
const selectBestInstance = vi.fn(
  (instanceTypes: RdsInstanceSpec[]): RdsInstanceSpec =>
    [...instanceTypes].sort(
      (a, b) =>
        (a.pricing?.onDemandHourlyUSD ?? 0) -
        (b.pricing?.onDemandHourlyUSD ?? 0),
    )[0],
);
const getInstanceSpec = vi.fn();

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) =>
    filterInstanceTypes(args[0] as { licenseType: string }),
  selectBestInstance: (...args: unknown[]) =>
    selectBestInstance(args[0] as RdsInstanceSpec[]),
  getInstanceSpec: (...args: unknown[]) => getInstanceSpec(...args),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
  getDeveloperEditionInstanceClasses: vi.fn(),
}));

const getSqlServerByomInstanceClasses = vi.fn(
  async () => new Set(['db.m7i.xlarge', 'db.r7i.xlarge']),
);

vi.mock('../pricing-client', () => ({
  getInstanceSpecsMapFromPricing: async () =>
    new Map([
      ['db.m7i.xlarge', { vCPU: 4, memoryGiB: 32 }],
      ['db.m5.xlarge', { vCPU: 4, memoryGiB: 32 }],
    ]),
  getSqlServerByomInstanceClasses: (...args: unknown[]) =>
    getSqlServerByomInstanceClasses(...(args as [string, string])),
}));

const { getSqlServerAssessment } = await import('./assessment.js');
const { SqlServerAssessmentError, SIZING_ERRORS } = await import('./error.js');

const baseInput: SqlServerAssessmentInput = {
  databaseVersion: '16',
  databaseEdition: 'Enterprise Edition',
  featureUsage: [],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 4,
    totalMemory: 16,
    metrics: {
      cpu: { p95: 0.5 },
      memory: { utilisationPercentage: 0.5 },
      iops: { max: 1000, min: 100 },
      maxThroughput: 100,
      totalStorage: 200,
    },
  },
};

const baseQuestionnaires: SqlServerAssessmentQuestionnaires = {
  isCOTSApplication: false,
  isCompatibleWithMinimumVersion: true,
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
  osLevelAccessRequired: false,
  systemAccessRequired: false,
  softwareAssuranceAvailable: true,
  requiresSSRS: false,
  requiresSSAS: false,
  isReadReplicaRequired: false,
  readReplicaCount: 0,
  isRebuildingIndexesOnlineRequired: false,
  isUpgradeTo2019OrNewerPlanned: false,
  allTableHavePK: true,
  usesSparseColumns: false,
  usesComputedColumns: false,
  usesTemporalTables: false,
  usesColumnLevelEncryption: false,
  usesClusteredColumnStoreIndex: false,
  usesMemoryOptimizedTables: false,
  usesDelayedDurability: false,
  minimalCutoverDowntimeRequired: false,
  requireMultiAZ: false,
  targetAWSRegion: 'ap-southeast-2',
  environment: 'prod',
};

beforeEach(() => {
  vi.clearAllMocks();
  filterInstanceTypes.mockImplementation(async (criteria) =>
    criteria.licenseType === 'rds-byom' ? byomPool : liPool,
  );
  getSqlServerByomInstanceClasses.mockResolvedValue(
    new Set(['db.m7i.xlarge', 'db.r7i.xlarge']),
  );
});

describe('SQL Server assessment — BYOM on regular RDS', () => {
  it('recommends the RDS platform with the BYOM license model', async () => {
    const result = await getSqlServerAssessment(baseInput, baseQuestionnaires);

    expect(result.error).toBeUndefined();
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
    expect(result.sizing?.instanceType).toBe('db.m7i.xlarge');
  });

  it('sizes and prices against the BYOM pricing rows on the regular engine', async () => {
    await getSqlServerAssessment(baseInput, baseQuestionnaires);

    const criteria = filterInstanceTypes.mock.calls[0][0] as {
      engine: string;
      licenseType: string;
    };
    // Regular RDS engine — BYOM must NOT route through RDS Custom. The engine
    // suffix is `-se` because this small Enterprise source is downgraded to
    // Standard by the edition step, which also drives the pricing SKU.
    expect(criteria.engine).toBe('sqlserver-se');
    expect(criteria.licenseType).toBe('rds-byom');
  });

  it('confirms the recommended instance family on the event trail', async () => {
    const result = await getSqlServerAssessment(baseInput, baseQuestionnaires);

    expect(result.eventTrail.join('\n')).toContain(
      'Recommended instance db.m7i.xlarge is on BYOM-eligible family m7i',
    );
  });

  it('says on the trail how much "optimise for license" is worth under BYOM', async () => {
    // The lever biases selection towards fewer vCPUs because SQL Server is
    // licensed per vCPU — but under BYOM that licence is the customer's own and
    // only the Windows fee scales with vCPU, so it saves far less than the
    // label implies. A reviewer comparing two records has to be able to see
    // which case they are looking at.
    const result = await getSqlServerAssessment(baseInput, {
      ...baseQuestionnaires,
      optimiseForLicense: true,
    });

    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
    expect(result.eventTrail.join('\n')).toContain(
      'only the Windows license fee scales with vCPU',
    );
  });

  it('does not add the BYOM caveat under License Included', async () => {
    const result = await getSqlServerAssessment(baseInput, {
      ...baseQuestionnaires,
      optimiseForLicense: true,
      softwareAssuranceAvailable: false,
    });

    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
    expect(result.eventTrail.join('\n')).not.toContain(
      'only the Windows license fee scales with vCPU',
    );
  });

  it('stays on License Included when Software Assurance is unavailable', async () => {
    const result = await getSqlServerAssessment(baseInput, {
      ...baseQuestionnaires,
      softwareAssuranceAvailable: false,
    });

    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
    expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
      licenseType: 'rds-li',
    });
  });

  describe('instance-family gate (decision-tree step 4)', () => {
    it('falls back to License Included when no BYOM family fits', async () => {
      // BYOM is published in the region, but no BYOM-priced class satisfies the
      // sizing requirements.
      filterInstanceTypes.mockImplementation(async (criteria) =>
        criteria.licenseType === 'rds-byom' ? [] : liPool,
      );

      const result = await getSqlServerAssessment(
        baseInput,
        baseQuestionnaires,
      );

      expect(result.error).toBeUndefined();
      expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
      expect(result.sizing?.instanceType).toBe('db.m5.xlarge');
      expect(result.eventTrail.join('\n')).toContain(
        'No BYOM-eligible instance family in ap-southeast-2 satisfies the sizing requirements; falling back to RDS License Included',
      );
    });

    it('prefers License Included over an under-provisioned BYOM instance', async () => {
      // Sizing's memory-priority fallback relaxes the vCPU floor when no class
      // satisfies both requirements, so a restricted BYOM family set can return
      // an undersized instance without throwing. The family gate only catches
      // "nothing found", so this used to stand as the recommendation even
      // though a License Included family met both requirements.
      // 8 vCPU x p95 0.5 => a vCPU requirement of 4.
      const demanding = {
        ...baseInput,
        utilisationMetrics: { ...baseInput.utilisationMetrics, vCPUCount: 8 },
      };
      const undersizedByom = candidate('db.m7i.large', 2, 0.2);
      const adequateLi = candidate('db.m5.xlarge', 4, 0.5);
      filterInstanceTypes.mockImplementation(async (criteria) =>
        criteria.licenseType === 'rds-byom' ? [undersizedByom] : [adequateLi],
      );

      const result = await getSqlServerAssessment(
        demanding,
        baseQuestionnaires,
      );

      expect(result.error).toBeUndefined();
      expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
      expect(result.sizing?.instanceType).toBe('db.m5.xlarge');
      const trail = result.eventTrail.join('\n');
      expect(trail).toContain(
        'BYOM-eligible families could only satisfy the memory requirement',
      );
      expect(trail).toContain('falling back to License Included');
    });

    it('keeps BYOM when License Included has no orderable class', async () => {
      // The one failure the License Included probe is allowed to absorb: it
      // means "License Included cannot do better", so the BYOM result stands.
      const demanding = {
        ...baseInput,
        utilisationMetrics: { ...baseInput.utilisationMetrics, vCPUCount: 8 },
      };
      const undersizedByom = candidate('db.m7i.large', 2, 0.2);
      filterInstanceTypes.mockImplementation(async (criteria) => {
        if (criteria.licenseType === 'rds-byom') return [undersizedByom];
        throw new SqlServerAssessmentError(
          SIZING_ERRORS.NO_INSTANCE_FOUND,
          'no License Included class is orderable',
          'sizing',
        );
      });

      const result = await getSqlServerAssessment(
        demanding,
        baseQuestionnaires,
      );

      expect(result.error).toBeUndefined();
      expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
      expect(result.eventTrail.join('\n')).toContain(
        'found no candidate either',
      );
    });

    it('surfaces a transient License Included sizing failure instead of keeping an under-provisioned BYOM instance', async () => {
      // The probe used to be wrapped in a bare `catch {}`, so a throttle or a
      // pricing outage was reported as "found no candidate either" and the
      // under-provisioned BYOM instance became the recommendation — a priced
      // answer with too few vCPU and no error raised anywhere.
      const demanding = {
        ...baseInput,
        utilisationMetrics: { ...baseInput.utilisationMetrics, vCPUCount: 8 },
      };
      const undersizedByom = candidate('db.m7i.large', 2, 0.2);
      filterInstanceTypes.mockImplementation(async (criteria) => {
        if (criteria.licenseType === 'rds-byom') return [undersizedByom];
        throw new Error('ThrottlingException: Rate exceeded');
      });

      const result = await getSqlServerAssessment(
        demanding,
        baseQuestionnaires,
      );

      expect(result.error).toBeDefined();
      expect(result.error?.message).toContain('Rate exceeded');
      expect(result.eventTrail.join('\n')).not.toContain(
        'found no candidate either',
      );
    });

    it('keeps BYOM when License Included cannot do better either', async () => {
      // 8 vCPU x p95 0.5 => a vCPU requirement of 4.
      const demanding = {
        ...baseInput,
        utilisationMetrics: { ...baseInput.utilisationMetrics, vCPUCount: 8 },
      };
      const undersized = candidate('db.m7i.large', 2, 0.2);
      filterInstanceTypes.mockImplementation(async () => [undersized]);

      const result = await getSqlServerAssessment(
        demanding,
        baseQuestionnaires,
      );

      expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
      expect(result.eventTrail.join('\n')).toContain(
        'cannot satisfy the vCPU requirement either; keeping the BYOM recommendation',
      );
    });

    it('surfaces the error instead of falling back when the license model was pinned by hand', async () => {
      filterInstanceTypes.mockImplementation(async (criteria) =>
        criteria.licenseType === 'rds-byom' ? [] : liPool,
      );

      const result = await getSqlServerAssessment(
        baseInput,
        baseQuestionnaires,
        { licenseModel: 'byom' },
      );

      expect(result.error?.code).toBe('SIZING_NO_MATCHING_INSTANCE_FOUND');
    });
  });

  describe('manual license-model override', () => {
    it('forces License Included on a BYOM-eligible record', async () => {
      const result = await getSqlServerAssessment(
        baseInput,
        baseQuestionnaires,
        { licenseModel: 'li' },
      );

      expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
      expect(result.eventTrail.join('\n')).toContain(
        'Using overridden license model: li',
      );
      // The BYOM gates are skipped entirely when the reviewer has decided.
      expect(getSqlServerByomInstanceClasses).not.toHaveBeenCalled();
    });

    it('narrows a BYOL override to BYOM, which is what SQL Server offers', async () => {
      // `RdsLicenseModel` is engine-agnostic, so 'byol' passes validation — but
      // SQL Server has no BYOL, and `pricingLicenseModel` maps any non-LI type
      // on a sqlserver engine to "Bring your own media". Reporting 'byol' would
      // have disagreed with the price that was actually charged.
      const result = await getSqlServerAssessment(
        baseInput,
        baseQuestionnaires,
        { licenseModel: 'byol' },
      );

      expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
      expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
        licenseType: 'rds-byom',
      });
      expect(result.eventTrail.join('\n')).toContain(
        'BYOL, which SQL Server does not offer on AWS',
      );
    });

    it('forces BYOM on a record with no Software Assurance', async () => {
      const result = await getSqlServerAssessment(
        baseInput,
        { ...baseQuestionnaires, softwareAssuranceAvailable: false },
        { licenseModel: 'byom' },
      );

      expect(result.target).toEqual({ target: 'rds', licenseModel: 'byom' });
    });
  });

  describe('RDS Custom BYOM', () => {
    const customQuestionnaires: SqlServerAssessmentQuestionnaires = {
      ...baseQuestionnaires,
      osLevelAccessRequired: true,
      minimalCutoverDowntimeRequired: false,
    };

    it('keeps the custom platform and routes to the custom engine', async () => {
      const result = await getSqlServerAssessment(
        baseInput,
        customQuestionnaires,
      );

      expect(result.target).toEqual({
        target: 'rds-custom',
        licenseModel: 'byom',
      });
      expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
        // `-se` after the edition downgrade, as above.
        engine: 'custom-sqlserver-se',
        licenseType: 'rds-byom',
      });
      // The BYOM gates apply to regular RDS only — RDS Custom BYOM is decided
      // by Software Assurance alone.
      expect(getSqlServerByomInstanceClasses).not.toHaveBeenCalled();
    });

    it('decides BYOM from Software Assurance when only the platform is overridden', async () => {
      // Step 3b assesses regular RDS only, so an `rds-custom` platform override
      // was pinned to License Included and sized against the AWS-provided media
      // SKUs — the wrong price for a customer who has Software Assurance.
      const result = await getSqlServerAssessment(
        baseInput,
        baseQuestionnaires,
        { targetPlatform: 'rds-custom' },
      );

      expect(result.target).toEqual({
        target: 'rds-custom',
        licenseModel: 'byom',
      });
      expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
        licenseType: 'rds-byom',
      });
      expect(result.eventTrail.join('\n')).toContain(
        'Software Assurance available, using RDS Custom for SQL Server BYOM for the overridden platform',
      );
    });

    it('uses License Included for an overridden RDS Custom without Software Assurance', async () => {
      const result = await getSqlServerAssessment(
        baseInput,
        { ...baseQuestionnaires, softwareAssuranceAvailable: false },
        { targetPlatform: 'rds-custom' },
      );

      expect(result.target).toEqual({
        target: 'rds-custom',
        licenseModel: 'li',
      });
      expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
        licenseType: 'rds-li',
      });
    });

    it('uses the RDS Custom migration strategies, not the managed-RDS ones', async () => {
      const result = await getSqlServerAssessment(
        baseInput,
        customQuestionnaires,
      );

      expect(result.migration).toBe('native-log-shipping');
    });
  });
});
