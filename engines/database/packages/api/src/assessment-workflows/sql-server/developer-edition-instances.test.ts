/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for filterDeveloperEditionInstances — the candidate-restriction
 * step for Developer Edition sources. The class list is resolved live from AWS
 * (RDS Custom orderable options for 2019/2022, published Developer pricing for
 * 2025+); this covers the filtering and the provenance recorded in the trail.
 */
import { describe, it, expect } from 'vitest';

import { filterDeveloperEditionInstances } from './developer-edition-instances.js';
import type { DeveloperEditionInstanceClasses } from '../rds-client';
import type { RdsInstanceSpec } from '../types';

function candidate(instanceType: string): RdsInstanceSpec {
  return {
    instanceType,
    vCPU: 4,
    memoryGiB: 32,
    storageOptions: [],
    pricing: { onDemandHourlyUSD: 1, licenseModel: 'License included' },
  };
}

function fromCustom(...classes: string[]): DeveloperEditionInstanceClasses {
  return {
    classes: new Set(classes),
    source: 'rds-custom-orderable',
    pricingEdition: 'Developer',
  };
}

function fromPricing(
  pricingEdition: string,
  ...classes: string[]
): DeveloperEditionInstanceClasses {
  return {
    classes: new Set(classes),
    source: 'published-pricing',
    pricingEdition,
  };
}

function keep(
  types: string[],
  supported: DeveloperEditionInstanceClasses | undefined,
  targetVersion: number,
  variant: 'ee' | 'se',
): string[] {
  return filterDeveloperEditionInstances(
    types.map(candidate),
    supported,
    targetVersion,
    variant,
    [],
  ).map((c) => c.instanceType);
}

describe('filterDeveloperEditionInstances', () => {
  it('keeps only classes in the resolved list (RDS Custom source)', () => {
    expect(
      keep(
        ['db.m6i.xlarge', 'db.r6i.2xlarge', 'db.m7i.xlarge', 'db.m6i.large'],
        fromCustom('db.m6i.xlarge', 'db.r6i.2xlarge'),
        16,
        'ee',
      ),
    ).toEqual(['db.m6i.xlarge', 'db.r6i.2xlarge']);
  });

  it('keeps only classes in the resolved list (published-pricing source)', () => {
    expect(
      keep(
        ['db.m8i.large', 'db.m7i.xlarge', 'db.m5.xlarge'],
        fromPricing('Standard Developer', 'db.m8i.large', 'db.m7i.xlarge'),
        17,
        'se',
      ),
    ).toEqual(['db.m8i.large', 'db.m7i.xlarge']);
  });

  it('returns nothing when the resolved list is empty', () => {
    expect(keep(['db.m6i.xlarge'], fromCustom(), 16, 'ee')).toEqual([]);
  });

  it('returns nothing when AWS supplies no class list at all', () => {
    expect(keep(['db.m6i.xlarge'], undefined, 17, 'se')).toEqual([]);
  });

  describe('event trail', () => {
    it('names the RDS Custom fleet as the source', () => {
      const trail: string[] = [];
      filterDeveloperEditionInstances(
        [candidate('db.m6i.xlarge')],
        fromCustom('db.m6i.xlarge'),
        16,
        'ee',
        trail,
      );
      const text = trail.join(' ');
      expect(text).toContain('Developer Edition (EE)');
      expect(text).toContain('came from the live AWS API');
      expect(text).toContain('orderable for RDS Custom SQL Server EE');
    });

    it('names the pricing edition as the source for 2025', () => {
      const trail: string[] = [];
      filterDeveloperEditionInstances(
        [candidate('db.m7i.large')],
        fromPricing('Standard Developer', 'db.m7i.large'),
        17,
        'se',
        trail,
      );
      const text = trail.join(' ');
      expect(text).toContain('came from the live AWS API');
      expect(text).toContain("publishes 'Standard Developer' pricing");
    });

    it('reports when AWS supplies no class list', () => {
      const trail: string[] = [];
      filterDeveloperEditionInstances(
        [candidate('db.m6i.xlarge')],
        undefined,
        17,
        'se',
        trail,
      );
      expect(trail.join(' ')).toContain('are unavailable from AWS');
    });

    it('omits the class-source line when logDecision is false', () => {
      const trail: string[] = [];
      filterDeveloperEditionInstances(
        [candidate('db.m6i.xlarge')],
        fromCustom('db.m6i.xlarge'),
        16,
        'ee',
        trail,
        false,
      );
      expect(trail).toEqual([]);
    });

    it('still reports an unavailable class list when logDecision is false', () => {
      const trail: string[] = [];
      filterDeveloperEditionInstances(
        [candidate('db.m6i.xlarge')],
        undefined,
        16,
        'ee',
        trail,
        false,
      );
      expect(trail.join(' ')).toContain('are unavailable from AWS');
    });
  });
});
