/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history, Property 2: Field diff computation correctness
 *
 * For any two inventory records (previous and current), the output of
 * computeFieldDiff should contain exactly the set of field keys whose values
 * differ between the two records, and for each such key, the previousValue
 * and newValue should match the respective record values.
 *
 * Validates: Requirements 2.1, 2.2
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { computeFieldDiff } from './revision-history.js';
import type { IInventoryRecord } from './inventory.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Minimal valid base record */
const BASE_RECORD: Record<string, unknown> = {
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
};

/** Generates a valid annotation field key */
const annotationKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{0,19}$/)
  .filter(
    (s) =>
      !(s in BASE_RECORD) &&
      s !== '__proto__' &&
      s !== 'constructor' &&
      s !== 'prototype',
  );

/** Generates a JSON-safe value for annotation fields */
const annotationValueArb = fc.oneof(
  fc.string({ minLength: 0, maxLength: 30 }),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
);

/** Generates a map of unique annotation key-value pairs */
const annotationMapArb = (
  minSize = 0,
  maxSize = 6,
): fc.Arbitrary<Map<string, unknown>> =>
  fc
    .array(fc.tuple(annotationKeyArb, annotationValueArb), {
      minLength: minSize,
      maxLength: maxSize,
    })
    .map((pairs) => {
      const map = new Map<string, unknown>();
      for (const [k, v] of pairs) {
        if (!map.has(k)) map.set(k, v);
      }
      return map;
    });

function buildRecord(annotations: Map<string, unknown>): IInventoryRecord {
  const record: Record<string, unknown> = { ...BASE_RECORD };
  for (const [k, v] of annotations) {
    record[k] = v;
  }
  return record as IInventoryRecord;
}

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 2: Field diff computation correctness', () => {
  it('diff contains exactly the changed fields with correct previous/new values', () => {
    /**
     * Validates: Requirements 2.1, 2.2
     *
     * For any two records with random annotation fields, computeFieldDiff
     * should return exactly the keys that differ, with correct values.
     */
    fc.assert(
      fc.property(
        annotationMapArb(0, 6),
        annotationMapArb(0, 6),
        (prevAnnotations, currAnnotations) => {
          const previous = buildRecord(prevAnnotations);
          const current = buildRecord(currAnnotations);
          const diff = computeFieldDiff(previous, current);

          const prevRecord = previous as Record<string, unknown>;
          const currRecord = current as Record<string, unknown>;

          // Compute expected changed keys
          const allKeys = new Set([
            ...Object.keys(prevRecord),
            ...Object.keys(currRecord),
          ]);
          const expectedChangedKeys = new Set<string>();
          for (const key of allKeys) {
            if (
              JSON.stringify(prevRecord[key]) !==
              JSON.stringify(currRecord[key])
            ) {
              expectedChangedKeys.add(key);
            }
          }

          // Diff should contain exactly the expected changed keys
          const diffKeys = new Set(diff.map((d) => d.fieldKey));
          expect(diffKeys).toEqual(expectedChangedKeys);

          // Each entry should have correct previous and new values
          for (const entry of diff) {
            expect(JSON.stringify(entry.previousValue)).toBe(
              JSON.stringify(prevRecord[entry.fieldKey]),
            );
            expect(JSON.stringify(entry.newValue)).toBe(
              JSON.stringify(currRecord[entry.fieldKey]),
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
