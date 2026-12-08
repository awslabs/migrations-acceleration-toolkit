/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { decideOracleTarget } from './target-selection';
import { OracleAssessmentError } from './errors';
import type { OracleUtilisationMetrics } from '../types';

/**
 * Builds utilisation metrics with database-level CPU driving the vCPU
 * requirement. `calculatevCPURequirements` returns min(dbMax, instanceMax),
 * so we pin instance CPU high and vary the database CPU to control the vCPU
 * requirement precisely.
 */
function metricsWithVcpu(dbCpu: number): OracleUtilisationMetrics {
  return {
    database: {
      cpu: { average: dbCpu, max: dbCpu },
      memory: { sgaAndPga: 8 },
      iops: { average: 100, max: 200 },
      storage: { allocated: 200, used: 100 },
      throughput: { average: 50, max: 100 },
    },
    instance: {
      vCPUCount: 8,
      cpu: { average: 1000, max: 1000 },
      memory: { total: 16, free: 8 },
      totalStorage: 200,
      nodes: 1,
      iops: { average: 100, max: 200 },
      throughput: { average: 50, max: 100 },
      racCluster: false,
    },
  };
}

const baseInput = {
  needsOsLevelOrSysAccess: false,
  version: '19',
  racRequired: false,
  featureUsage: [] as string[],
  preferLicenseIncluded: false,
  utilisationMetrics: metricsWithVcpu(4),
};

const RAC = 'Real Application Clusters (RAC)';

describe('decideOracleTarget', () => {
  it('recommends EC2 when OS-level or system access is required', () => {
    const trail: string[] = [];
    const result = decideOracleTarget(
      { ...baseInput, needsOsLevelOrSysAccess: true },
      trail,
    );
    expect(result.target).toBe('ec2');
    expect(trail.some((t) => t.includes('OS level or system access'))).toBe(
      true,
    );
  });

  describe('feature compatibility', () => {
    it('recommends EC2 when an unsupported feature is used and RAC is not required', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        {
          ...baseInput,
          featureUsage: ['Flashback Database'],
          racRequired: false,
        },
        trail,
      );
      expect(result.target).toBe('ec2');
      expect(
        trail.some((t) => t.includes('Unsupported features detected')),
      ).toBe(true);
    });
  });

  /**
   * Whether the target needs RAC is the "RAC required" questionnaire answer,
   * which takes precedence over whether the source runs RAC today. RDS offers
   * no RAC at all, so an answer of Yes always ends in a specialist referral,
   * and an answer of No leaves the source's own RAC usage as nothing more than
   * a feature it is not taking with it.
   */
  describe('target RAC requirement', () => {
    it('refers to a specialist when a RAC source needs RAC on the target', () => {
      const trail: string[] = [];
      expect(() =>
        decideOracleTarget(
          { ...baseInput, featureUsage: [RAC], racRequired: true },
          trail,
        ),
      ).toThrow(OracleAssessmentError);
      expect(
        trail.some((t) => t.includes('RAC is required on the target')),
      ).toBe(true);
    });

    it('refers to a specialist when a single-instance source needs RAC on the target', () => {
      const trail: string[] = [];
      expect(() =>
        decideOracleTarget(
          { ...baseInput, featureUsage: [], racRequired: true },
          trail,
        ),
      ).toThrow(OracleAssessmentError);
    });

    it('assesses a RAC source for RDS when the target does not need RAC', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        { ...baseInput, featureUsage: [RAC], racRequired: false },
        trail,
      );
      // RAC is an RDS-unsupported feature, but the target is not keeping it, so
      // it must not be what pushes this database off RDS.
      expect(result.target).toBe('rds');
      expect(result.licenseModel).toBe('byol');
      expect(trail.some((t) => t.includes('Source uses RAC'))).toBe(true);
      expect(
        trail.some((t) => t.includes('Unsupported features detected')),
      ).toBe(false);
    });

    it('still recommends EC2 for a RAC source that uses another unsupported feature', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        {
          ...baseInput,
          featureUsage: [RAC, 'Database Vault'],
          racRequired: false,
        },
        trail,
      );
      expect(result.target).toBe('ec2');
      expect(
        trail.some(
          (t) =>
            t.includes('Unsupported features detected') &&
            t.includes('Database Vault') &&
            !t.includes(RAC),
        ),
      ).toBe(true);
    });

    it('assesses a single-instance source for RDS when the target does not need RAC', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        { ...baseInput, featureUsage: [], racRequired: false },
        trail,
      );
      expect(result.target).toBe('rds');
      expect(result.licenseModel).toBe('byol');
      expect(trail.some((t) => t.includes('Source does not use RAC'))).toBe(
        true,
      );
    });
  });

  describe('RDS capacity assessment', () => {
    it('recommends RDS BYOL when within capacity and license-included is not preferred', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        { ...baseInput, preferLicenseIncluded: false },
        trail,
      );
      expect(result.target).toBe('rds');
      expect(result.licenseModel).toBe('byol');
    });

    it('recommends RDS License Included when within the 16-vCPU limit', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        {
          ...baseInput,
          preferLicenseIncluded: true,
          utilisationMetrics: metricsWithVcpu(8),
        },
        trail,
      );
      expect(result.target).toBe('rds');
      expect(result.licenseModel).toBe('li');
    });

    it('throws when license-included is preferred but vCPU exceeds 16', () => {
      const trail: string[] = [];
      expect(() =>
        decideOracleTarget(
          {
            ...baseInput,
            preferLicenseIncluded: true,
            utilisationMetrics: metricsWithVcpu(20),
          },
          trail,
        ),
      ).toThrow(OracleAssessmentError);
    });

    it('recommends EC2 when capacity exceeds RDS limits', () => {
      const trail: string[] = [];
      // 300 vCPU exceeds the 192 vCPU RDS max capacity.
      const result = decideOracleTarget(
        { ...baseInput, utilisationMetrics: metricsWithVcpu(300) },
        trail,
      );
      expect(result.target).toBe('ec2');
      expect(trail.some((t) => t.includes('Capacity exceeds RDS limits'))).toBe(
        true,
      );
    });
  });
});
