/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { FetchLike } from './client.js';
import { enrichRecordsWithLaborCost, targetLaborFor } from './labor-cost.js';
import type { DbcServer } from './types.js';

const CONFIG = {
  endpoint: 'https://dbc.example/api',
  apiKey: 'api-key',
  userId: 'alice',
  user_key: 'k',
};
const quiet = { log: vi.fn(), warn: vi.fn() };

function rec(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'DB',
    sourceEngine: 'oracle',
    dbEngineEdition: 'EE',
    clusterVcpuCount: 8,
    storageAllocatedGb: 500,
    targetAWSRegion: 'us-east-1',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byol',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.r6i.large',
    ...overrides,
  } as unknown as IInventoryRecord;
}

/** DBC's labor rates: source 1000/vCPU-year, target 100/vCPU-year. */
const SOURCE_RATE = 1000;
const TARGET_RATE = 100;

/**
 * DBC answer for a request: source labor as one total, target labor per
 * server for an instance sized exactly to the source vCPUs.
 */
function dbcBody(servers: DbcServer[]) {
  const vcpus = servers.reduce((n, s) => n + s.vcpu, 0);
  return JSON.stringify({
    summary: {
      totalServerCount: servers.length,
      totalVCPUs: vcpus,
      onPremBreakdown: { labor_cost: SOURCE_RATE * vcpus },
      totalAnnualLaborCost: TARGET_RATE * vcpus,
    },
    instanceGroups: servers.map((s) => ({
      serverName: s.serverName,
      vcpu: s.vcpu,
      AnnualRDSLaborCost: TARGET_RATE * s.vcpu,
      pricingError: false,
      pricingNote: '',
    })),
    report_id: 'r1',
  });
}

/** Fetch stub that prices every server it is sent. */
function dbcFetch(): FetchLike & { mock: ReturnType<typeof vi.fn>['mock'] } {
  return vi.fn<FetchLike>(async (_url, init) => {
    const body = JSON.parse(init.body) as { servers: DbcServer[] };
    return {
      ok: true,
      status: 200,
      text: async () => dbcBody(body.servers),
    };
  }) as unknown as FetchLike & { mock: ReturnType<typeof vi.fn>['mock'] };
}

describe('targetLaborFor', () => {
  const group = {
    serverName: 'A',
    vcpu: 16,
    AnnualRDSLaborCost: 6763.61,
    pricingError: false,
  };

  it('rescales DBC’s figure to the recommended vCPUs', () => {
    // 6763.61 / 16 vCPU = 422.73 per vCPU; MAT right-sized to 4 vCPUs
    expect(targetLaborFor(group, 4)).toBe(1690.9);
  });

  it('uses DBC’s own instance size when MAT has no vCPU count', () => {
    expect(targetLaborFor(group, undefined)).toBe(6763.61);
  });

  it('returns nothing for a missing or unpriced server', () => {
    expect(targetLaborFor(undefined, 4)).toBeUndefined();
    expect(
      targetLaborFor(
        { ...group, pricingError: true, AnnualRDSLaborCost: 0 },
        4,
      ),
    ).toBeUndefined();
    expect(targetLaborFor({ ...group, AnnualRDSLaborCost: null }, 4)).toBe(
      undefined,
    );
  });
});

describe('enrichRecordsWithLaborCost', () => {
  it('is a no-op when the integration is unavailable', async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const records = [rec()];
    const { records: out, summary } = await enrichRecordsWithLaborCost(
      records,
      'm1',
      { loadConfig: async () => null, fetchImpl, log: quiet },
    );
    expect(summary).toEqual({
      enabled: false,
      batches: 0,
      failedBatches: 0,
      recordsPriced: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(out[0]!.recSourceLaborYearlyUSD).toBeUndefined();
    expect(out[0]!.recTargetLaborYearlyUSD).toBeUndefined();
  });

  it('splits source labor by vCPU share and scales target labor to the recommended vCPUs', async () => {
    const fetchImpl = dbcFetch();
    const records = [
      rec({ dbIdentifier: 'A', clusterVcpuCount: 8, recInstanceVcpu: 4 }),
      rec({ dbIdentifier: 'B', targetAWSRegion: 'eu-west-1' }),
      rec({ dbIdentifier: 'C', included: false }),
      rec({ dbIdentifier: 'D', clusterVcpuCount: 24, recInstanceVcpu: 12 }),
    ];
    const { records: out, summary } = await enrichRecordsWithLaborCost(
      records,
      'm1',
      { loadConfig: async () => CONFIG, fetchImpl, log: quiet },
    );

    expect(summary).toEqual({
      enabled: true,
      batches: 2,
      failedBatches: 0,
      recordsPriced: 3,
    });
    // us-east-1 batch (A + D): source total 32000 split 8:24; target per
    // server 100/vCPU applied to the recommended 4 and 12 vCPUs
    expect(out[0]).toMatchObject({
      recSourceLaborYearlyUSD: 8000,
      recTargetLaborYearlyUSD: 400,
    });
    expect(out[3]).toMatchObject({
      recSourceLaborYearlyUSD: 24000,
      recTargetLaborYearlyUSD: 1200,
    });
    // eu-west-1 batch (B alone, 8 vCPUs, no recInstanceVcpu): DBC's own size
    expect(out[1]).toMatchObject({
      recSourceLaborYearlyUSD: 8000,
      recTargetLaborYearlyUSD: 800,
    });
    expect(out[2]!.recSourceLaborYearlyUSD).toBeUndefined();
    // inputs untouched
    expect(records[0]!.recSourceLaborYearlyUSD).toBeUndefined();
    // credentials + placeholders go in the body, in the cmdb shape
    const body = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    expect(body).toMatchObject({
      dbc_model: 'cmdb',
      userId: 'alice',
      user_key: 'k',
      customer_name: 'mat-m1',
      opportunity_id: 'MAT',
      tcoHorizon: 1,
    });
    expect(body.servers.map((s: DbcServer) => s.serverName)).toEqual([
      'A',
      'D',
    ]);
  });

  it('matches servers by name and skips target labor for an unpriced server', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          summary: {
            totalServerCount: 2,
            onPremBreakdown: { labor_cost: 16000 },
          },
          // DBC lists the priced server first regardless of input order
          instanceGroups: [
            {
              serverName: 'ORCL (2)',
              vcpu: 8,
              AnnualRDSLaborCost: 800,
              pricingError: false,
            },
            {
              serverName: 'ORCL',
              vcpu: 8,
              AnnualRDSLaborCost: 0,
              pricingError: true,
              pricingNote: 'No matching target instance found',
            },
          ],
        }),
    });
    const { records: out, summary } = await enrichRecordsWithLaborCost(
      [
        rec({ dbIdentifier: 'ORCL', recInstanceVcpu: 8 }),
        rec({ dbIdentifier: 'ORCL', recInstanceVcpu: 2 }),
      ],
      'm1',
      { loadConfig: async () => CONFIG, fetchImpl, log: quiet },
    );
    expect(summary.recordsPriced).toBe(2);
    expect(out[0]).toMatchObject({ recSourceLaborYearlyUSD: 8000 });
    expect(out[0]!.recTargetLaborYearlyUSD).toBeUndefined();
    expect(out[1]).toMatchObject({
      recSourceLaborYearlyUSD: 8000,
      recTargetLaborYearlyUSD: 200,
    });
    expect(quiet.warn).toHaveBeenCalledWith(
      expect.stringContaining('No matching target instance found'),
    );
  });

  it('clears stale labor values and survives a failing batch', async () => {
    let call = 0;
    const fetchImpl: FetchLike = async () => {
      call++;
      if (call === 1) {
        return { ok: false, status: 500, text: async () => 'boom' };
      }
      // Source priced, no per-server groups → only the source field is set
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            summary: {
              totalServerCount: 1,
              onPremBreakdown: { labor_cost: 5 },
            },
          }),
      };
    };
    const records = [
      rec({
        dbIdentifier: 'A',
        recSourceLaborYearlyUSD: 999,
        recTargetLaborYearlyUSD: 999,
      }),
      rec({ dbIdentifier: 'B', targetAWSRegion: 'eu-west-1' }),
    ];
    const { records: out, summary } = await enrichRecordsWithLaborCost(
      records,
      'm1',
      { loadConfig: async () => CONFIG, fetchImpl, log: quiet, concurrency: 1 },
    );
    expect(summary).toMatchObject({
      enabled: true,
      batches: 2,
      failedBatches: 1,
    });
    // A's batch failed: stale numbers gone, nothing new written
    expect(out[0]!.recSourceLaborYearlyUSD).toBeUndefined();
    expect(out[0]!.recTargetLaborYearlyUSD).toBeUndefined();
    // B priced with no groups → only the source field is set
    expect(out[1]!.recSourceLaborYearlyUSD).toBe(5);
    expect(out[1]!.recTargetLaborYearlyUSD).toBeUndefined();
    expect(quiet.warn).toHaveBeenCalled();
  });

  it('treats an empty default calculation (0 servers priced) as a failed batch', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          summary: {
            totalServerCount: 0,
            onPremBreakdown: { labor_cost: 0 },
            totalAnnualLaborCost: 0,
          },
          instanceGroups: [],
          report_id: 'empty',
        }),
    });
    const { records: out, summary } = await enrichRecordsWithLaborCost(
      [rec({ dbIdentifier: 'A' })],
      'm1',
      { loadConfig: async () => CONFIG, fetchImpl, log: quiet },
    );
    expect(summary).toEqual({
      enabled: true,
      batches: 1,
      failedBatches: 1,
      recordsPriced: 0,
    });
    expect(out[0]!.recSourceLaborYearlyUSD).toBeUndefined();
    expect(quiet.warn).toHaveBeenCalledWith(
      expect.stringContaining('priced 0 of 1 server(s)'),
    );
  });
});
