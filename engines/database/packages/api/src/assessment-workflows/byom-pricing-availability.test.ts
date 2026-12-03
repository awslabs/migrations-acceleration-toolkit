/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for `getSqlServerByomInstanceClasses` — the engine's BYOM
 * availability source for both the region gate and the instance-family gate
 * (`DescribeOrderableDBInstanceOptions` accepts `bring-your-own-media` but
 * returns no options until the account completes the BYOM own-media
 * prerequisite, so published pricing is the only usable source).
 *
 * Only regular-RDS "Bring your own media" rows for the requested edition count:
 * RDS Custom BYOM is priced from its own `deploymentModel: 'Custom'` SKUs, and
 * the Developer editions publish under their own `databaseEdition` strings.
 *
 * Driven through the real pricing-dataset parser with a stubbed `fetch`, mirroring
 * the shape of the live `AmazonRDS` offer file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getSqlServerByomInstanceClasses } from './pricing-client';

/** One instance SKU, in the live offer-file shape. */
function product(
  sku: string,
  attributes: Record<string, string>,
): [string, unknown] {
  return [
    sku,
    {
      sku,
      productFamily: 'Database Instance',
      attributes: {
        databaseEngine: 'SQL Server',
        deploymentOption: 'Single-AZ',
        vcpu: '4',
        memory: '32 GiB',
        ...attributes,
      },
    },
  ];
}

function priceTerm(sku: string) {
  return {
    [`${sku}.TERM`]: {
      priceDimensions: {
        [`${sku}.TERM.DIM`]: {
          unit: 'Hrs',
          pricePerUnit: { USD: '0.9880000000' },
        },
      },
    },
  };
}

function offerFile(products: [string, unknown][], region: string) {
  const withRegion = products.map(([sku, p]) => {
    const prod = p as { attributes: Record<string, string> };
    prod.attributes.regionCode = region;
    return [sku, prod] as [string, unknown];
  });
  return {
    formatVersion: 'v1.0',
    products: Object.fromEntries(withRegion),
    terms: {
      OnDemand: Object.fromEntries(
        withRegion.flatMap(([sku]) => Object.entries(priceTerm(sku))),
      ),
      Reserved: {},
    },
  };
}

function mockFetchOnce(payload: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => payload })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getSqlServerByomInstanceClasses', () => {
  it('returns the BYOM classes published for the edition', async () => {
    // Unique region per test to avoid the module-level 24h pricing cache.
    const region = 'byom-test-1';
    mockFetchOnce(
      offerFile(
        [
          product('A', {
            instanceType: 'db.m7i.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'Bring your own media',
            engineMediaType: 'Customer-provided',
          }),
          product('B', {
            instanceType: 'db.r7i.2xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'Bring your own media',
            engineMediaType: 'Customer-provided',
          }),
          // RDS-only family, no EC2 counterpart — must still be reported.
          product('C', {
            instanceType: 'db.x2m.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'Bring your own media',
            engineMediaType: 'Customer-provided',
          }),
        ],
        region,
      ),
    );

    const classes = await getSqlServerByomInstanceClasses(region, 'Enterprise');

    expect([...classes].sort()).toEqual([
      'db.m7i.xlarge',
      'db.r7i.2xlarge',
      'db.x2m.xlarge',
    ]);
  });

  it('excludes other editions, License Included rows and RDS Custom SKUs', async () => {
    const region = 'byom-test-2';
    mockFetchOnce(
      offerFile(
        [
          product('A', {
            instanceType: 'db.m7i.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'Bring your own media',
          }),
          product('B', {
            instanceType: 'db.m8i.xlarge',
            databaseEdition: 'Standard',
            licenseModel: 'Bring your own media',
          }),
          product('C', {
            instanceType: 'db.m6i.xlarge',
            databaseEdition: 'Enterprise Developer',
            licenseModel: 'Bring your own media',
          }),
          product('D', {
            instanceType: 'db.m5.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'License included',
          }),
          product('E', {
            instanceType: 'db.r5.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'Bring your own media',
            deploymentModel: 'Custom',
            engineMediaType: 'Customer-provided',
          }),
          product('F', {
            instanceType: 'db.m7i.4xlarge',
            databaseEngine: 'Oracle',
            licenseModel: 'Bring your own media',
            databaseEdition: 'Enterprise',
          }),
        ],
        region,
      ),
    );

    const classes = await getSqlServerByomInstanceClasses(region, 'Enterprise');

    expect([...classes]).toEqual(['db.m7i.xlarge']);
  });

  it('returns an empty set when the region publishes no BYOM pricing', async () => {
    const region = 'byom-test-3';
    mockFetchOnce(
      offerFile(
        [
          product('A', {
            instanceType: 'db.m7i.xlarge',
            databaseEdition: 'Enterprise',
            licenseModel: 'License included',
          }),
        ],
        region,
      ),
    );

    const classes = await getSqlServerByomInstanceClasses(region, 'Enterprise');

    expect(classes.size).toBe(0);
  });

  it('propagates a pricing-dataset load failure to the caller', async () => {
    // The dataset loader rethrows, so the BYOM gate — not this function — owns
    // the degradation policy (fall back to License Included and say why on the
    // event trail). Asserted here so that contract cannot drift silently.
    const region = 'byom-test-4';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );

    await expect(
      getSqlServerByomInstanceClasses(region, 'Enterprise'),
    ).rejects.toThrow('network down');
  });
});
