/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Live integration test for the AWS Pricing Calculator estimate builder.
 *
 * This builds an estimate from a recommendation, POSTs it to the real
 * (undocumented, public) calculator `saveAs` endpoint, then re-fetches the stored
 * estimate blob to prove the round-trip works and our mapped fields survive. It is
 * NETWORK-DEPENDENT and therefore opt-in:
 *
 *   RUN_CALCULATOR_LIVE=1 npx vitest run src/pricing-calculator/client.integration.test.ts
 *
 * Skipped by default so CI stays hermetic.
 */
import { describe, it, expect } from 'vitest';
import { buildCalculatorEstimate } from './estimate-builder.js';
import { resolveCalculatorConfig } from './calculator-config.js';
import type { IInventoryRecord } from '../schema/inventory.js';

const live = process.env.RUN_CALCULATOR_LIVE === '1';
const d = live ? describe : describe.skip;

/** CloudFront origin that serves saved estimate blobs (retrieve side). */
const BLOB_ORIGIN = 'https://d3knqfixx3sbls.cloudfront.net';

function sqlServerRecord(): IInventoryRecord {
  return {
    dbIdentifier: 'PROD-CRM-01',
    clusterName: 'crm-cluster',
    sourceEngine: 'sqlserver',
    dbEngineVersion: '2019',
    dbEngineEdition: 'Standard',
    isRacCluster: false,
    nodeCount: 1,
    targetAWSRegion: 'us-west-2',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byom',
    recEdition: 'standard-edition',
    recInstanceType: 'db.r6i.large',
    recRequireMultiAZ: true,
    recStorageType: 'gp3',
    recStorageSizeGB: 500,
    recPricingYearlyUSD: 12000,
    recStorageYearlyUSD: 600,
  } as unknown as IInventoryRecord;
}

function parseSavedKey(payload: any): string | undefined {
  if (typeof payload?.savedKey === 'string') return payload.savedKey;
  if (typeof payload?.body === 'string') {
    try {
      return JSON.parse(payload.body).savedKey;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

d('AWS Pricing Calculator live round-trip', () => {
  it('resolves config, builds an estimate, and stores our mapped fields', async () => {
    // Exercise the full self-healing path: resolve the calculator's own config
    // (endpoint + form schema), then build + POST to the resolved endpoint.
    const config = await resolveCalculatorConfig();
    expect(config.saveAsEndpoint).toMatch(/^https:\/\//);
    const estimate = buildCalculatorEstimate(
      sqlServerRecord(),
      new Date().toISOString(),
      config,
    );

    const res = await fetch(config.saveAsEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(estimate),
    });
    expect(res.ok).toBe(true);
    const id = parseSavedKey(await res.json());
    expect(id, 'no savedKey returned').toMatch(/^[a-f0-9]{40}$/);

    // Re-fetch the stored blob and confirm our fields round-tripped.
    const blob = await fetch(`${BLOB_ORIGIN}/${id}`).then((r) => r.json());
    const svc = Object.values(blob.services)[0] as any;
    expect(svc.serviceCode).toBe('amazonRDSForSQLServer');
    expect(svc.region).toBe('us-west-2');
    expect(svc.regionName).toBe('US West (Oregon)');
    const row = svc.calculationComponents.columnFormIPM.value[0];
    expect(row['Instance Type'].value).toBe('db.r6i.large');
    expect(row['Deployment Option'].value).toBe('Multi-AZ');
    expect(svc.calculationComponents.storageType.value).toBe(
      'General Purpose-GP3',
    );
    // gp3 requires IOPS + throughput inputs, else the calculator's
    // "Update estimate" recompute produces a wrong/negative total.
    expect(svc.calculationComponents.gp3Iops).toBeDefined();
    expect(svc.calculationComponents.gp3Throughput).toBeDefined();
    // Privacy: no customer identifiers in the stored blob.
    const serialized = JSON.stringify(blob);
    expect(serialized).not.toContain('PROD-CRM-01');
    expect(serialized).not.toContain('crm-cluster');
  }, 30000);
});
