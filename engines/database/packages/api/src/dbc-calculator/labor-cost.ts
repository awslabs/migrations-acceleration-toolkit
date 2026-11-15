/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Post-assessment enrichment: annotate assessed records with the yearly labor
 * cost of running the source database and its recommended AWS target, as
 * estimated by the DBC calculator.
 *
 * Behaviour contract (mirrors the other optional cost features):
 * - Off AWS, or with no readable `mat/dbc-calculator` secret, this is a no-op.
 * - Any request failure is logged and leaves the affected records untouched;
 *   the assessment itself never fails because of labor cost.
 * - Records that were excluded, failed assessment, or lack sizing are skipped.
 *
 * DBC's labor model is linear in vCPU (operate hours × blended rate ÷ vCPUs
 * per sysadmin), which is what makes the two allocations below exact:
 * - Source labor is reported only as a request total
 *   (`summary.onPremBreakdown.labor_cost`); it is split back over the servers
 *   by source vCPU share.
 * - Target labor is reported per server (`instanceGroups[].AnnualRDSLaborCost`)
 *   for the instance DBC chose. Its per-vCPU rate is applied to the vCPUs MAT
 *   actually recommended, so a right-sized target shows the smaller figure.
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  DbcCalculatorError,
  postDbcCalculation,
  type FetchLike,
} from './client.js';
import { loadDbcCalculatorConfig, type DbcCalculatorConfig } from './config.js';
import {
  buildDbcBatches,
  buildDbcRequest,
  type DbcBatch,
} from './request-builder.js';
import type { DbcInstanceGroup } from './types.js';

export interface LaborCostDeps {
  loadConfig?: () => Promise<DbcCalculatorConfig | null>;
  fetchImpl?: FetchLike;
  /** Run this many DBC requests concurrently (they are independent). */
  concurrency?: number;
  log?: Pick<Console, 'log' | 'warn'>;
}

export interface LaborCostSummary {
  /** Whether the integration was available (AWS + secret readable). */
  enabled: boolean;
  batches: number;
  failedBatches: number;
  recordsPriced: number;
}

export const LABOR_COST_FIELDS = [
  'recSourceLaborYearlyUSD',
  'recTargetLaborYearlyUSD',
] as const satisfies readonly (keyof IInventoryRecord)[];

function roundUsd(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(value * 100) / 100;
}

function positive(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Split `total` across `weights` proportionally; `undefined` when no total. */
function allocate(
  total: number | null | undefined,
  weights: number[],
): (number | undefined)[] {
  if (typeof total !== 'number' || !Number.isFinite(total)) {
    return weights.map(() => undefined);
  }
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0) return weights.map(() => roundUsd(total / weights.length));
  return weights.map((w) => roundUsd((total * w) / sum));
}

/**
 * Yearly target labor for a record, from the DBC figure for the instance DBC
 * chose, rescaled to the vCPUs MAT recommended. `undefined` when DBC could not
 * price the server (it then reports 0 labor) or MAT has no vCPU count.
 */
export function targetLaborFor(
  group: DbcInstanceGroup | undefined,
  recommendedVcpus: number | undefined,
): number | undefined {
  if (!group || group.pricingError) return undefined;
  const dbcLabor = positive(group.AnnualRDSLaborCost);
  const dbcVcpus = positive(group.vcpu);
  if (dbcLabor === undefined || dbcVcpus === undefined) return undefined;
  const vcpus = recommendedVcpus ?? dbcVcpus;
  return roundUsd((dbcLabor / dbcVcpus) * vcpus);
}

/**
 * Return a copy of `records` with labor-cost fields populated where DBC
 * returned them. Stale labor values from a previous pass are cleared first so
 * a re-assessment that can no longer reach DBC doesn't show outdated numbers.
 */
export async function enrichRecordsWithLaborCost(
  records: IInventoryRecord[],
  migrationId: string,
  deps: LaborCostDeps = {},
): Promise<{ records: IInventoryRecord[]; summary: LaborCostSummary }> {
  const log = deps.log ?? console;
  const loadConfig = deps.loadConfig ?? loadDbcCalculatorConfig;

  const cleared = records.map((record) => {
    if (record.included === false) return record;
    const copy = { ...record } as IInventoryRecord;
    for (const field of LABOR_COST_FIELDS) delete copy[field];
    return copy;
  });
  const summary: LaborCostSummary = {
    enabled: false,
    batches: 0,
    failedBatches: 0,
    recordsPriced: 0,
  };

  const config = await loadConfig();
  if (!config) return { records: cleared, summary };
  summary.enabled = true;

  const batches = buildDbcBatches(cleared);
  summary.batches = batches.length;
  if (batches.length === 0) return { records: cleared, summary };

  log.log(
    `[DbcCalculator] Requesting labor cost for ${batches.reduce((n, b) => n + b.servers.length, 0)} database(s) in ${batches.length} request(s)`,
  );

  const out = [...cleared];
  const runBatch = async (batch: DbcBatch): Promise<void> => {
    try {
      const response = await postDbcCalculation(
        config.endpoint,
        config.apiKey,
        buildDbcRequest(config, migrationId, batch),
        { fetchImpl: deps.fetchImpl },
      );
      const priced = response.summary.totalServerCount ?? 0;
      if (priced === 0) {
        throw new DbcCalculatorError(
          `DBC calculator priced 0 of ${batch.servers.length} server(s) and returned its empty default calculation (report_id ${response.report_id ?? 'n/a'})`,
        );
      }
      const groupsByName = new Map<string, DbcInstanceGroup>();
      for (const group of response.instanceGroups ?? []) {
        groupsByName.set(group.serverName, group);
      }

      const sourceVcpus = batch.servers.map((server) => server.vcpu);
      const sourceShares = allocate(
        response.summary.onPremBreakdown?.labor_cost,
        sourceVcpus,
      );
      batch.recordIndices.forEach((recordIndex, i) => {
        const server = batch.servers[i]!;
        const group = groupsByName.get(server.serverName);
        if (group?.pricingError) {
          log.warn(
            `[DbcCalculator] No target labor cost for "${server.serverName}": ${group.pricingNote || 'DBC could not price the target'}`,
          );
        }
        const source = sourceShares[i];
        const target = targetLaborFor(
          group,
          positive(out[recordIndex]!.recInstanceVcpu),
        );
        if (source === undefined && target === undefined) return;
        out[recordIndex] = {
          ...out[recordIndex]!,
          ...(source !== undefined && { recSourceLaborYearlyUSD: source }),
          ...(target !== undefined && { recTargetLaborYearlyUSD: target }),
        };
        summary.recordsPriced++;
      });
    } catch (error) {
      summary.failedBatches++;
      const message = error instanceof Error ? error.message : String(error);
      log.warn(
        `[DbcCalculator] Labor cost unavailable for ${batch.servers.length} database(s) in ${batch.region}: ${message}`,
      );
    }
  };

  const concurrency = Math.max(1, deps.concurrency ?? 2);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor++]!;
        await runBatch(batch);
      }
    }),
  );

  return { records: out, summary };
}
