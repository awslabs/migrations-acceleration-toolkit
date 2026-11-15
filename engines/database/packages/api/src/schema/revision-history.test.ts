/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  computeFieldDiff,
  type IFieldChangeEntry,
} from './revision-history.js';
import type { IInventoryRecord } from './inventory.js';

/**
 * Helper to create a minimal valid IInventoryRecord with optional overrides.
 */
function makeRecord(overrides: Record<string, unknown> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'db-1',
    clusterName: 'cluster-1',
    dbEngineVersion: '19.0',
    dbEngineEdition: 'Enterprise',
    isRacCluster: false,
    nodeCount: 1,
    pdbCount: 1,
    sgaPgaTotalGb: 8,
    storageAllocatedGb: 100,
    storageUsedGb: 50,
    tableCount: 10,
    viewCount: 5,
    indexCount: 20,
    storedProcCount: 3,
    functionCount: 2,
    triggerCount: 1,
    tablesWithoutPk: 0,
    featureUsage: [],
    dbLinkCount: 0,
    saPrivilegeCount: 0,
    jobCount: 0,
    biComponents: [],
    haSetup: 'none',
    eeFeatureUsage: [],
    clusterVcpuCount: 4,
    clusterTotalMemoryGb: 16,
    clusterFreeMemoryGb: 8,
    clusterTotalStorageGb: 200,
    clusterCpuAvgP99: 0.5,
    clusterCpuMaxP90: 0.7,
    clusterIopsAvgP99: 100,
    clusterIopsMaxP50: 80,
    clusterThroughputAvgP99: 50,
    clusterThroughputMaxP50: 40,
    clusterNetThroughputAvg: 10,
    clusterNetThroughputMax: 20,
    dbRedoRateAvgP99: 5,
    dbRedoRateMaxP50: 3,
    targetAWSRegion: 'us-east-1',
    included: true,
    ...overrides,
  } as IInventoryRecord;
}

describe('computeFieldDiff', () => {
  it('returns empty array for identical records', () => {
    const record = makeRecord();
    const diff = computeFieldDiff(record, { ...record });
    expect(diff).toEqual([]);
  });

  it('detects a single field change', () => {
    const previous = makeRecord({ storageUsedGb: 50 });
    const current = makeRecord({ storageUsedGb: 75 });
    const diff = computeFieldDiff(previous, current);

    expect(diff).toHaveLength(1);
    expect(diff[0]).toEqual({
      fieldKey: 'storageUsedGb',
      previousValue: 50,
      newValue: 75,
    });
  });

  it('detects multiple field changes', () => {
    const previous = makeRecord({ storageUsedGb: 50, nodeCount: 1 });
    const current = makeRecord({ storageUsedGb: 75, nodeCount: 3 });
    const diff = computeFieldDiff(previous, current);

    const changedKeys = diff.map((d: IFieldChangeEntry) => d.fieldKey).sort();
    expect(changedKeys).toEqual(['nodeCount', 'storageUsedGb']);

    const storageChange = diff.find(
      (d: IFieldChangeEntry) => d.fieldKey === 'storageUsedGb',
    );
    expect(storageChange).toEqual({
      fieldKey: 'storageUsedGb',
      previousValue: 50,
      newValue: 75,
    });

    const nodeChange = diff.find(
      (d: IFieldChangeEntry) => d.fieldKey === 'nodeCount',
    );
    expect(nodeChange).toEqual({
      fieldKey: 'nodeCount',
      previousValue: 1,
      newValue: 3,
    });
  });

  it('detects added annotation fields', () => {
    const previous = makeRecord();
    const current = makeRecord({ customAnnotation: 'new-value' });
    const diff = computeFieldDiff(previous, current);

    const addedEntry = diff.find(
      (d: IFieldChangeEntry) => d.fieldKey === 'customAnnotation',
    );
    expect(addedEntry).toEqual({
      fieldKey: 'customAnnotation',
      previousValue: undefined,
      newValue: 'new-value',
    });
  });

  it('detects removed annotation fields', () => {
    const previous = makeRecord({ customAnnotation: 'old-value' });
    const current = makeRecord();
    const diff = computeFieldDiff(previous, current);

    const removedEntry = diff.find(
      (d: IFieldChangeEntry) => d.fieldKey === 'customAnnotation',
    );
    expect(removedEntry).toEqual({
      fieldKey: 'customAnnotation',
      previousValue: 'old-value',
      newValue: undefined,
    });
  });
});
