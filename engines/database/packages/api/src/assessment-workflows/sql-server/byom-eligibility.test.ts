/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the RDS BYOM eligibility gates (decision-tree step 2 and 3):
 * edition, recommended major version, SSRS/SSAS, region availability and
 * Software Assurance. Every failing gate must fall back to License Included and
 * say why on the event trail.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSqlServerByomInstanceClasses = vi.fn(
  async () =>
    new Set([
      'db.m7i.xlarge',
      'db.m8i.xlarge',
      'db.r7i.xlarge',
      'db.x2m.xlarge',
    ]),
);

vi.mock('../pricing-client', () => ({
  getSqlServerByomInstanceClasses: (...args: unknown[]) =>
    getSqlServerByomInstanceClasses(...(args as [string, string])),
  getInstanceSpecsMapFromPricing: async () => new Map(),
}));

const { assessByomEligibility } = await import('./target-selection.js');

type Input = Parameters<typeof assessByomEligibility>[0];

const baseInput: Input = {
  recommendedEdition: 'enterprise-edition',
  recommendedMajorVersion: 16,
  region: 'ap-southeast-2',
  requiresSSRS: false,
  requiresSSAS: false,
  softwareAssuranceAvailable: true,
  environment: 'prod',
};

async function assess(overrides: Partial<Input> = {}) {
  const trail: string[] = [];
  const licenseModel = await assessByomEligibility(
    { ...baseInput, ...overrides },
    trail,
  );
  return { licenseModel, trail: trail.join('\n') };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSqlServerByomInstanceClasses.mockResolvedValue(
    new Set([
      'db.m7i.xlarge',
      'db.m8i.xlarge',
      'db.r7i.xlarge',
      'db.x2m.xlarge',
    ]),
  );
});

describe('assessByomEligibility', () => {
  it('recommends BYOM when every gate passes', async () => {
    const { licenseModel, trail } = await assess();
    expect(licenseModel).toBe('byom');
    expect(trail).toContain('All BYOM checks passed');
  });

  it('reports the BYOM instance families offered in the region', async () => {
    const { trail } = await assess();
    // Families, de-duplicated and sorted — not the raw class list.
    expect(trail).toContain(
      'BYOM is offered for SQL Server Enterprise in ap-southeast-2 on instance families: m7i, m8i, r7i, x2m',
    );
  });

  it.each([
    ['enterprise-edition', 16],
    ['standard-edition', 15],
    ['standard-edition', 17],
  ] as const)(
    'accepts %s on major version %i',
    async (recommendedEdition, recommendedMajorVersion) => {
      const { licenseModel } = await assess({
        recommendedEdition,
        recommendedMajorVersion,
      });
      expect(licenseModel).toBe('byom');
    },
  );

  it('falls back to License Included for Web Edition', async () => {
    const { licenseModel, trail } = await assess({
      recommendedEdition: 'web-edition',
    });
    expect(licenseModel).toBe('li');
    expect(trail).toContain('has no BYOM offering');
    expect(getSqlServerByomInstanceClasses).not.toHaveBeenCalled();
  });

  it('falls back to License Included below SQL Server 2019', async () => {
    const { licenseModel, trail } = await assess({
      recommendedMajorVersion: 14,
    });
    expect(licenseModel).toBe('li');
    expect(trail).toContain('major version 14 is not offered with BYOM');
  });

  it.each([
    [{ requiresSSRS: true }, 'SSRS'],
    [{ requiresSSAS: true }, 'SSAS'],
    [{ requiresSSRS: true, requiresSSAS: true }, 'SSRS and SSAS'],
  ])('falls back to License Included when %o', async (flags, label) => {
    const { licenseModel, trail } = await assess(flags);
    expect(licenseModel).toBe('li');
    expect(trail).toContain(`Workload requires ${label}`);
  });

  it('falls back to License Included in a region with no BYOM pricing', async () => {
    getSqlServerByomInstanceClasses.mockResolvedValue(new Set());
    const { licenseModel, trail } = await assess({ region: 'eu-central-2' });
    expect(licenseModel).toBe('li');
    expect(trail).toContain(
      'AWS publishes no SQL Server Enterprise BYOM pricing in eu-central-2',
    );
  });

  it('falls back to License Included without Software Assurance', async () => {
    const { licenseModel, trail } = await assess({
      softwareAssuranceAvailable: false,
    });
    expect(licenseModel).toBe('li');
    expect(trail).toContain('Software Assurance is not available');
  });

  it('degrades to License Included when the pricing probe fails', async () => {
    getSqlServerByomInstanceClasses.mockRejectedValue(
      new Error('pricing dataset unavailable'),
    );
    const { licenseModel, trail } = await assess();
    expect(licenseModel).toBe('li');
    expect(trail).toContain('Unable to determine BYOM availability');
    expect(trail).toContain('pricing dataset unavailable');
  });

  describe('Developer Edition', () => {
    it('is BYOM outside production without a Software Assurance check', async () => {
      const { licenseModel, trail } = await assess({
        recommendedEdition: 'developer-edition',
        environment: 'non-prod',
        softwareAssuranceAvailable: false,
      });
      expect(licenseModel).toBe('byom');
      expect(trail).toContain('no Software Assurance precondition');
      // Developer is published under its own editions, so the Enterprise /
      // Standard BYOM region probe does not apply.
      expect(getSqlServerByomInstanceClasses).not.toHaveBeenCalled();
    });

    it('falls back to License Included in production', async () => {
      const { licenseModel, trail } = await assess({
        recommendedEdition: 'developer-edition',
        environment: 'prod',
      });
      expect(licenseModel).toBe('li');
      expect(trail).toContain('not licensed for production use');
    });
  });
});
