/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * End-to-end tests for the Oracle license model across all three paths into it:
 * the computed one (no override), a platform override, and a license-model
 * override on its own.
 *
 * The clamp used to sit on the override paths only, so the *computed* result
 * could report (and price) License Included for an Enterprise Edition source —
 * a SKU Oracle does not publish. And because the license-model override was
 * applied only after `decideOracleTarget` had run, overriding to BYOL could not
 * get a reviewer past the License-Included vCPU ceiling that same decision
 * raises.
 */
import type {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
  RdsInstanceSpec,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const candidate: RdsInstanceSpec = {
  instanceType: 'db.r5.xlarge',
  vCPU: 4,
  memoryGiB: 32,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 16000,
      maxIops: 256000,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
  ],
  pricing: { onDemandHourlyUSD: 1, licenseModel: 'Bring your own license' },
};

/** Too large for SE2 (16 vCPU / 128 GiB), to drive the post-re-size check. */
const oversizedForSe2: RdsInstanceSpec = {
  ...candidate,
  instanceType: 'db.r5.8xlarge',
  vCPU: 32,
  memoryGiB: 256,
};

const filterInstanceTypes = vi.fn(
  async (_criteria: unknown): Promise<RdsInstanceSpec[]> => [candidate],
);

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (types: RdsInstanceSpec[]) => types[0],
  getInstanceSpec: vi.fn(),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

vi.mock('../pricing-client', () => ({
  getInstanceSpecsMapFromPricing: async () =>
    new Map([
      ['db.r5.xlarge', { vCPU: 4, memoryGiB: 32 }],
      ['db.r5.8xlarge', { vCPU: 32, memoryGiB: 256 }],
    ]),
}));

const { getOracleAssessment } = await import('./assessment.js');

/** Database-level CPU drives the vCPU requirement (min of db and instance). */
function metrics(dbCpu: number) {
  return {
    database: {
      cpu: { average: dbCpu, max: dbCpu },
      memory: { sgaAndPga: 8 },
      iops: { average: 100, max: 200 },
      storage: { allocated: 200, used: 100 },
      throughput: { average: 50, max: 100 },
    },
    instance: {
      vCPUCount: 64,
      cpu: { average: 10000, max: 10000 },
      memory: { total: 64, free: 32 },
      totalStorage: 200,
      nodes: 1,
      iops: { average: 100, max: 200 },
      throughput: { average: 50, max: 100 },
      racCluster: false,
    },
  };
}

function input(databaseEdition: string, dbCpu = 4): OracleAssessmentInput {
  return {
    databaseVersion: '19.0',
    databaseEdition,
    featureUsage: [],
    isRACCluster: false,
    sourcePlatform: 'on-premises',
    utilisationMetrics: metrics(dbCpu),
  };
}

const baseQuestionnaires: OracleAssessmentQuestionnaires = {
  isIsvCotsApplication: false,
  isCompatibleWithMinimumVersion: true,
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
  osLevelAccessRequired: false,
  systemAccessRequired: false,
  preferLicenseIncluded: false,
  optimiseForLicense: false,
  isReadReplicaRequired: false,
  readReplicaCount: 0,
  preferEnterpriseEdition: false,
  allTableHavePK: true,
  tablesWithoutPK: 0,
  minimalCutoverDowntimeRequired: false,
  preferGoldenGate: false,
  requireMultiAZ: false,
  targetAWSRegion: 'us-east-1',
  environment: 'prod',
};

beforeEach(() => {
  vi.clearAllMocks();
  filterInstanceTypes.mockResolvedValue([candidate]);
});

describe('Oracle license model — computed path (no override)', () => {
  it('keeps License Included for a Standard Edition 2 source that prefers it', async () => {
    const result = await getOracleAssessment(input('Standard Edition 2'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
    expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
      licenseType: 'rds-li',
    });
  });

  it('prices a downgraded SE2 recommendation against SE2, not the source Enterprise engine', async () => {
    // The engine name carries the edition and is derived from the *source*, so
    // sizing ran on `oracle-ee` — where `rds-li` is coerced to BYOL, Enterprise
    // having no License Included SKU. The recommendation therefore read
    // "SE2, License Included" with an Enterprise BYOL price beside it.
    const result = await getOracleAssessment(input('Enterprise Edition'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('standard-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });

    // Sized twice: once to feed the downgrade decision, then again against the
    // edition actually being recommended.
    const engines = filterInstanceTypes.mock.calls.map(
      (c) => (c[0] as { engine: string }).engine,
    );
    expect(engines[0]).toBe('oracle-ee');
    expect(engines.at(-1)).toBe('oracle-se2');
    expect(result.eventTrail.join('\n')).toContain(
      're-sizing against oracle-se2 so the price matches the recommendation',
    );
  });

  it('reverts to Enterprise when the re-sized SE2 instance exceeds SE2 limits', async () => {
    // `downgradeEdition` validated the FIRST sizing, which ran on `oracle-ee`.
    // The re-size picks from a different candidate pool (different engine →
    // different per-class vCPU accounting and orderable classes), so the SE2
    // ceiling has to be re-checked against what came back: otherwise the
    // recommendation is SE2 License Included on an instance SE2 cannot run.
    filterInstanceTypes.mockImplementation(async (criteria: unknown) => {
      const { engine } = criteria as { engine: string };
      return engine === 'oracle-se2' ? [oversizedForSe2] : [candidate];
    });

    const result = await getOracleAssessment(input('Enterprise Edition'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    // Enterprise, not SE2 — and BYOL, because Oracle does not offer Enterprise
    // with License Included.
    expect(result.edition).toBe('enterprise-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    // The Enterprise sizing is kept, not the oversized SE2 one.
    expect(result.sizing?.instanceType).toBe('db.r5.xlarge');
    const trail = result.eventTrail.join('\n');
    expect(trail).toContain(
      "exceeds Standard Edition 2's limits (16 vCPU / 128 GiB)",
    );
    expect(trail).toContain('does not offer with License Included');
  });

  it('raises instead of rewriting an overridden SE2 edition that cannot fit', async () => {
    // The computed path falls back to Enterprise; an override must not be
    // silently replaced. The reviewer pinned SE2 for a workload SE2 cannot run,
    // so the record is routed for review with the same error the computed path
    // raises — rather than coming back as Enterprise + BYOL, neither of which
    // they asked for.
    filterInstanceTypes.mockImplementation(async (criteria: unknown) => {
      const { engine } = criteria as { engine: string };
      return engine === 'oracle-se2' ? [oversizedForSe2] : [candidate];
    });

    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { edition: 'standard-edition' },
    );

    expect(result.error?.code).toBe(
      'EDITION_DOWNGRADE_INSTANCE_EXCEEDS_STANDARD_EDITION_LIMIT',
    );
    expect(result.error?.message).toContain('manually overridden');
  });

  it('moves the edition to match the sizing it kept when the re-size fails', async () => {
    // The catch used to keep the oracle-ee sizing while leaving the edition on
    // SE2 and the licence on LI — "SE2, License Included" beside an Enterprise
    // BYOL price, the exact mismatch this phase exists to remove. Nothing
    // downstream reads the event trail, so the structured fields have to move.
    //
    // The re-size fails the way it really fails: no orderable SE2 class, so the
    // real `sizeRdsInstance` raises its own `NO_INSTANCE_FOUND`
    // (OracleAssessmentError). An earlier version of this test threw a plain
    // `Error` from the mock instead, which is why it passed while the catch
    // was rethrowing every OracleAssessmentError and failing the assessment.
    filterInstanceTypes.mockImplementation(async (criteria: unknown) => {
      const { engine } = criteria as { engine: string };
      return engine === 'oracle-se2' ? [] : [candidate];
    });

    const result = await getOracleAssessment(input('Enterprise Edition'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    expect(result.sizing?.instanceType).toBe('db.r5.xlarge');
    expect(result.eventTrail.join('\n')).toContain(
      'keeping the oracle-ee sizing and recommending enterprise-edition to match it',
    );
  });

  it('propagates a failed re-size when the edition was overridden', async () => {
    // Same failure, but the edition is the reviewer's: reverting it would
    // un-pin their choice, and keeping it would price a different edition. So
    // the failure surfaces.
    filterInstanceTypes.mockImplementation(async (criteria: unknown) => {
      const { engine } = criteria as { engine: string };
      return engine === 'oracle-se2' ? [] : [candidate];
    });

    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { edition: 'standard-edition' },
    );

    // The real sizing error, propagated rather than swallowed.
    expect(result.error?.code).toBe('SIZING_NO_MATCHING_INSTANCE_FOUND');
    expect(result.edition).not.toBe('enterprise-edition');
  });

  it('does not re-size when the edition decision leaves the engine alone', async () => {
    const result = await getOracleAssessment(input('Standard Edition 2'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    const engines = filterInstanceTypes.mock.calls.map(
      (c) => (c[0] as { engine: string }).engine,
    );
    expect(new Set(engines)).toEqual(new Set(['oracle-se2']));
  });

  it('keeps License Included for an Enterprise Edition source and downgrades it to SE2', async () => {
    // License Included is an SE2 offering, and this is how the workflow gets
    // there: an EE source that prefers License Included is downgraded. A clamp
    // keyed on the *source* edition forced BYOL here and disabled the downgrade
    // entirely, because `downgradeEdition` only downgrades an EE source when the
    // license is License Included.
    const result = await getOracleAssessment(input('Enterprise Edition'), {
      ...baseQuestionnaires,
      preferLicenseIncluded: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('standard-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
  });

  it('records BYOL when an edition override pins Enterprise Edition', async () => {
    // An edition override bypasses the downgrade, so it is the one way the
    // recommendation can end up on Enterprise Edition while the license model
    // says License Included — a pair Oracle does not offer. Reconciled after
    // the edition decision.
    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { edition: 'enterprise-edition' },
    );

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    expect(result.eventTrail.join('\n')).toContain(
      'does not offer with License Included',
    );
  });

  it('prices an Enterprise-pinned record as BYOL, matching the reported model', async () => {
    // The reconciliation used to run after sizing and read-replica pricing, so
    // this record reported BYOL while both prices had been computed as License
    // Included — a combination RDS does not sell. An overridden edition is known
    // before sizing, so it is settled there.
    const result = await getOracleAssessment(
      input('Standard Edition 2'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { edition: 'enterprise-edition' },
    );

    expect(result.error).toBeUndefined();
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    // The price the recommendation quotes has to be the BYOL price.
    expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
      licenseType: 'rds-byol',
    });
  });

  it('keeps License Included when the edition is overridden to SE2', async () => {
    // The mirror case: a reviewer downgrading an EE source by hand and asking
    // for License Included used to be forced to BYOL by the source-edition
    // clamp, leaving an SE2 recommendation priced as BYOL.
    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { edition: 'standard-edition' },
    );

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('standard-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
  });
});

describe('Oracle license model — override-only path', () => {
  it('lets a BYOL override clear the License-Included vCPU ceiling error', async () => {
    // 32 vCPU + "prefer License Included" is exactly the combination
    // decideOracleTarget rejects with LICENSE_INCLUDED_VCPU_LIMIT. Overriding
    // the license model to BYOL is the reviewer's way out of that error, so the
    // override has to reach the decision, not just its result.
    const unresolved = await getOracleAssessment(
      input('Standard Edition 2', 32),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
    );
    expect(unresolved.error?.code).toBe(
      'TARGET_SELECTION_LICENSE_INCLUDED_VCPU_LIMIT_EXCEEDED',
    );

    const resolved = await getOracleAssessment(
      input('Standard Edition 2', 32),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { licenseModel: 'byol' },
    );
    expect(resolved.error).toBeUndefined();
    expect(resolved.target).toEqual({ target: 'rds', licenseModel: 'byol' });
  });

  it.each([
    [16, 'at the ceiling'],
    [17, 'one vCPU over it'],
  ])(
    'treats the License Included ceiling the same way on both paths (%i vCPU, %s)',
    async (requiredVCpu, _label) => {
      // The two paths deliberately differ in *how* they enforce this, which is
      // why the clamp is given `requiredVCpu` only when `decideOracleTarget`
      // was bypassed: the computed path raises an actionable specialist error,
      // and the override path — which never reaches that decision — clamps to
      // BYOL instead of erroring on a reviewer's own instruction. What must
      // match is the boundary itself, pinned here from both directions.
      const computed = await getOracleAssessment(
        input('Standard Edition 2', requiredVCpu),
        { ...baseQuestionnaires, preferLicenseIncluded: true },
      );
      const overridden = await getOracleAssessment(
        input('Standard Edition 2', requiredVCpu),
        { ...baseQuestionnaires, preferLicenseIncluded: true },
        { targetPlatform: 'rds' },
      );

      if (requiredVCpu <= 16) {
        expect(computed.error).toBeUndefined();
        expect(computed.target).toEqual({ target: 'rds', licenseModel: 'li' });
        expect(overridden.target).toEqual({
          target: 'rds',
          licenseModel: 'li',
        });
      } else {
        expect(computed.error?.code).toBe(
          'TARGET_SELECTION_LICENSE_INCLUDED_VCPU_LIMIT_EXCEEDED',
        );
        expect(overridden.error).toBeUndefined();
        expect(overridden.target).toEqual({
          target: 'rds',
          licenseModel: 'byol',
        });
        expect(overridden.eventTrail.join('\n')).toContain(
          'not offered for Oracle above 16 vCPU',
        );
      }
    },
  );

  it('applies a license-model override with no platform override', async () => {
    const result = await getOracleAssessment(
      input('Standard Edition 2'),
      { ...baseQuestionnaires, preferLicenseIncluded: false },
      { licenseModel: 'li' },
    );

    expect(result.target).toEqual({ target: 'rds', licenseModel: 'li' });
    expect(result.eventTrail.join('\n')).toContain(
      'Using overridden license model: li',
    );
  });

  it('clamps a BYOM override, which Oracle does not offer', async () => {
    const result = await getOracleAssessment(
      input('Standard Edition 2'),
      baseQuestionnaires,
      { licenseModel: 'byom' },
    );

    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
      licenseType: 'rds-byol',
    });
  });
});

describe('Oracle license model — platform override path', () => {
  it('enforces the License Included vCPU ceiling that the bypassed decision would have', async () => {
    // A platform override skips decideOracleTarget, so its 16-vCPU ceiling on
    // License Included never ran — nothing stopped an LI recommendation for a
    // 32-vCPU workload, a configuration AWS does not offer.
    const result = await getOracleAssessment(
      input('Standard Edition 2', 32),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { targetPlatform: 'rds' },
    );

    expect(result.error).toBeUndefined();
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    expect(result.eventTrail.join('\n')).toContain(
      'not offered for Oracle above 16 vCPU',
    );
  });

  it('clamps RDS Custom to BYOL even when License Included is preferred', async () => {
    const result = await getOracleAssessment(
      input('Standard Edition 2'),
      { ...baseQuestionnaires, preferLicenseIncluded: true },
      { targetPlatform: 'rds-custom' },
    );

    expect(result.target).toEqual({
      target: 'rds-custom',
      licenseModel: 'byol',
    });
    expect(filterInstanceTypes.mock.calls[0][0]).toMatchObject({
      licenseType: 'rds-byol',
    });
  });
});
