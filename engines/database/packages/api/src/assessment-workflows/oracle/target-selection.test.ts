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
  useRACOrExadata: false,
  featureUsage: [] as string[],
  preferLicenseIncluded: false,
  utilisationMetrics: metricsWithVcpu(4),
};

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
    it('recommends EC2 when an unsupported feature is used (no RAC/Exadata)', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        {
          ...baseInput,
          featureUsage: ['Flashback Database'],
          useRACOrExadata: false,
        },
        trail,
      );
      expect(result.target).toBe('ec2');
      expect(
        trail.some((t) => t.includes('Unsupported features detected')),
      ).toBe(true);
    });

    it('throws a specialist error when an unsupported feature is used with RAC/Exadata', () => {
      const trail: string[] = [];
      expect(() =>
        decideOracleTarget(
          {
            ...baseInput,
            featureUsage: ['Real Application Clusters (RAC)'],
            useRACOrExadata: true,
          },
          trail,
        ),
      ).toThrow(OracleAssessmentError);
    });
  });

  describe('RDS capacity assessment', () => {
    it('recommends RDS BYOL when within capacity and license-included is not preferred', () => {
      const trail: string[] = [];
      const result = decideOracleTarget(
        { ...baseInput, preferLicenseIncluded: false },
        trail,
      );
      expect(result.target).toBe('rds-byol');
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
      expect(result.target).toBe('rds-li');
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
