/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Mock the Savings Plans client ─────────────────────────────────────────────
// The loader makes one or more DescribeSavingsPlansOfferingRates calls (paginated
// via nextToken); we capture the command inputs and return canned pages.

const mockSend = vi.fn();
const clientCtor = vi.fn();

vi.mock('@aws-sdk/client-savingsplans', () => ({
  SavingsplansClient: vi.fn().mockImplementation(function (cfg) {
    clientCtor(cfg);
    return { send: mockSend };
  }),
  DescribeSavingsPlansOfferingRatesCommand: vi
    .fn()
    .mockImplementation(function (input) {
      return { __type: 'DescribeRates', input };
    }),
}));

import {
  clearSavingsPlanCache,
  getSavingsPlanLoadError,
  getSavingsPlanMap,
  getSavingsPlanRateForInstance,
} from './saving-plan-client.js';

/**
 * Build a raw API rate row for an engine + db.<class> with an hourly SP rate.
 * `usageCategory` mirrors the real API: `InstanceUsage` is the Single-AZ
 * per-instance compute rate; `MirrorUsage` / `Multi-AZUsage` are the Multi-AZ
 * standby rows the lookup must ignore.
 */
function rate(
  engine: string,
  instanceType: string,
  rateStr: string,
  usageCategory = 'InstanceUsage',
) {
  return {
    usageType: `${usageCategory}:${instanceType}`,
    operation: 'CreateDBInstance:0002',
    rate: rateStr,
    unit: 'Hrs',
    productType: 'RDS',
    serviceCode: 'AmazonRDS',
    properties: [
      { name: 'productDescription', value: engine },
      { name: 'region', value: 'us-east-1' },
      { name: 'instanceType', value: instanceType },
      { name: 'instanceFamily', value: instanceType.split('.')[1] },
    ],
    savingsPlanOffering: {
      offeringId: 'abc123',
      planType: 'Database',
      paymentOption: 'No Upfront',
      durationSeconds: 31536000,
      currency: 'USD',
      planDescription: 'RDS Database SP',
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearSavingsPlanCache();
});

describe('saving-plan-client', () => {
  it('targets the global us-east-1 endpoint and the RDS Database scope', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
    });

    await getSavingsPlanMap('eu-west-1');

    // Client is created against the global savingsplans endpoint...
    expect(clientCtor).toHaveBeenCalledWith({ region: 'us-east-1' });
    // ...but the *rates* are filtered to the requested target region + RDS scope.
    const input = mockSend.mock.calls[0][0].input;
    expect(input.savingsPlanTypes).toEqual(['Database']);
    expect(input.products).toEqual(['RDS']);
    expect(input.serviceCodes).toEqual(['AmazonRDS']);
    expect(input.filters).toEqual([{ name: 'region', values: ['eu-west-1'] }]);
  });

  it('follows nextToken pagination and merges all pages', async () => {
    mockSend
      .mockResolvedValueOnce({
        searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
        nextToken: 'page2',
      })
      .mockResolvedValueOnce({
        searchResults: [rate('SQL Server', 'db.r6g.xlarge', '0.2')],
      });

    const map = await getSavingsPlanMap('us-east-1');

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[1][0].input.nextToken).toBe('page2');
    expect(map.size).toBe(2);
  });

  it('normalises a rate and looks it up by engine + instance type', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.123')],
    });

    const found = await getSavingsPlanRateForInstance(
      'us-east-1',
      'SQL Server',
      'db.r6g.large',
    );

    expect(found).toBeDefined();
    expect(found!.rateHourlyUSD).toBeCloseTo(0.123);
    expect(found!.rateUnit).toBe('Hrs');
    expect(found!.engine).toBe('SQL Server');
    expect(found!.instanceFamily).toBe('r6g');
    expect(found!.paymentOption).toBe('No Upfront');
    expect(found!.durationSeconds).toBe(31536000);
  });

  it('distinguishes engines: the SAME instance class resolves per engine', async () => {
    // Same class db.r7i.2xlarge is offered under both SQL Server and Oracle at
    // different rates — matching on instance type alone would be ambiguous.
    mockSend.mockResolvedValueOnce({
      searchResults: [
        rate('SQL Server', 'db.r7i.2xlarge', '0.8'),
        rate('Oracle', 'db.r7i.2xlarge', '0.42'),
      ],
    });

    const sql = await getSavingsPlanRateForInstance(
      'us-east-1',
      'SQL Server',
      'db.r7i.2xlarge',
    );
    const oracle = await getSavingsPlanRateForInstance(
      'us-east-1',
      'Oracle',
      'db.r7i.2xlarge',
    );

    expect(sql!.rateHourlyUSD).toBeCloseTo(0.8);
    expect(oracle!.rateHourlyUSD).toBeCloseTo(0.42);
  });

  it('returns the Single-AZ InstanceUsage rate, not the Multi-AZ standby row', async () => {
    // The caller applies its own Multi-AZ multiplier to the Single-AZ rate, so
    // the lookup must ignore MirrorUsage / Multi-AZUsage rows to avoid
    // double-counting the standby.
    mockSend.mockResolvedValueOnce({
      searchResults: [
        rate('SQL Server', 'db.m8i.4xlarge', '2.2784', 'MirrorUsage'),
        rate('SQL Server', 'db.m8i.4xlarge', '1.1392', 'InstanceUsage'),
      ],
    });

    const found = await getSavingsPlanRateForInstance(
      'us-east-1',
      'SQL Server',
      'db.m8i.4xlarge',
    );
    expect(found!.rateHourlyUSD).toBeCloseTo(1.1392);
    expect(found!.usageCategory).toBe('InstanceUsage');
  });

  it('strips the regional usageType prefix so non-us-east-1 rates resolve', async () => {
    // Outside us-east-1 the API prefixes the usageType with a regional code
    // (e.g. `APS2-InstanceUsage:…`). The category must normalise to the bare
    // `InstanceUsage` (and `Multi-AZUsage`) or the lookup silently drops the SP
    // in every region except us-east-1.
    mockSend.mockResolvedValueOnce({
      searchResults: [
        rate('Oracle', 'db.r7i.xlarge', '0.96', 'APS2-Multi-AZUsage'),
        rate('Oracle', 'db.r7i.xlarge', '0.48', 'APS2-InstanceUsage'),
      ],
    });

    const found = await getSavingsPlanRateForInstance(
      'ap-southeast-2',
      'Oracle',
      'db.r7i.xlarge',
    );
    expect(found).toBeDefined();
    expect(found!.rateHourlyUSD).toBeCloseTo(0.48); // the InstanceUsage row, not the Multi-AZ one
    expect(found!.usageCategory).toBe('InstanceUsage');
  });

  it('returns undefined for an instance with no published SP rate', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
    });

    const found = await getSavingsPlanRateForInstance(
      'us-east-1',
      'SQL Server',
      'db.m5.24xlarge',
    );
    expect(found).toBeUndefined();
  });

  it('returns undefined when the instance exists only under a different engine', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
    });

    const found = await getSavingsPlanRateForInstance(
      'us-east-1',
      'Oracle',
      'db.r6g.large',
    );
    expect(found).toBeUndefined();
  });

  it('caches per region: a second lookup does not re-call the API', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
    });

    await getSavingsPlanMap('us-east-1');
    await getSavingsPlanMap('us-east-1');

    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('degrades gracefully to an empty map when the API call fails', async () => {
    mockSend.mockRejectedValueOnce(new Error('AccessDenied'));

    const map = await getSavingsPlanMap('us-east-1');
    expect(map.size).toBe(0);

    // The empty result is cached, so a transient failure is not retried within
    // the TTL window.
    await getSavingsPlanMap('us-east-1');
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('records the load error (not swallowed) so callers can surface it', async () => {
    const denied = new Error('User is not authorized to perform: ...');
    denied.name = 'AccessDeniedException';
    mockSend.mockRejectedValueOnce(denied);

    const err = await getSavingsPlanLoadError('us-east-1');
    expect(err).toBeDefined();
    expect(err!.name).toBe('AccessDeniedException');
    expect(err!.message).toContain('not authorized');

    // Cached alongside the empty map: the failing call is not retried.
    await getSavingsPlanLoadError('us-east-1');
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('reports no load error on a successful fetch (even with no rate for an instance)', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [rate('SQL Server', 'db.r6g.large', '0.1')],
    });

    const err = await getSavingsPlanLoadError('us-east-1');
    expect(err).toBeUndefined();
  });

  it('drops rows with a missing or non-numeric rate', async () => {
    mockSend.mockResolvedValueOnce({
      searchResults: [
        rate('SQL Server', 'db.r6g.large', '0.1'),
        { ...rate('SQL Server', 'db.r6g.xlarge', 'NaN'), rate: 'not-a-number' },
        { ...rate('SQL Server', 'db.r6g.2xlarge', '0'), rate: undefined },
      ],
    });

    const map = await getSavingsPlanMap('us-east-1');
    expect(map.size).toBe(1);
  });
});
