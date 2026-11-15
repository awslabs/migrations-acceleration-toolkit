/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: dynamic-annotation-fields, Property 4: Annotation field round-trip persistence
 *
 * Property-based tests verifying that annotation fields survive a
 * JSON.stringify → JSON.parse → InventoryRecordSchema.parse() round-trip.
 *
 * The persistence format is JSON (IInventoryData). Since annotation fields are
 * extra keys on the record objects and the schema uses .passthrough(), they are
 * naturally serialized/deserialized with JSON.
 *
 * Validates: Requirements 4.1, 4.2, 4.3
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { InventoryRecordSchema, type IInventoryRecord } from './inventory.js';

// ─── Known schema keys (from InventoryRecordSchema) ─────────────────────────

const KNOWN_SCHEMA_KEYS = new Set<string>([
  'dbIdentifier',
  'clusterName',
  'cdbName',
  'migrationSchemas',
  'sourceEngine',
  'dbEngineVersion',
  'dbEngineEdition',
  'isRacCluster',
  'nodeCount',
  'pdbCount',
  'sgaPgaTotalGb',
  'storageAllocatedGb',
  'storageUsedGb',
  'tableCount',
  'viewCount',
  'indexCount',
  'storedProcCount',
  'functionCount',
  'triggerCount',
  'trustworthyProperty',
  'tablesWithoutPk',
  'tablesWithoutKeyCount',
  'tablesWithoutKey',
  'dmsUnsupportedTypeTableCount',
  'dmsUnsupportedTypeTables',
  'featureUsage',
  'dbLinkCount',
  'saPrivilegeCount',
  'jobCount',
  'biComponents',
  'haSetup',
  'eeFeatureUsage',
  'clusterVcpuCount',
  'clusterTotalMemoryGb',
  'clusterFreeMemoryGb',
  'clusterTotalStorageGb',
  'clusterCpuAvgP99',
  'clusterCpuMaxP90',
  'clusterIopsAvgP99',
  'clusterIopsMaxP50',
  'clusterThroughputAvgP99',
  'clusterThroughputMaxP50',
  'clusterNetThroughputAvg',
  'clusterNetThroughputMax',
  'dbCpuAvgP99',
  'dbCpuMaxP90',
  'dbIopsAvgP99',
  'dbIopsMaxP50',
  'dbThroughputAvgP99',
  'dbThroughputMaxP50',
  'dbRedoRateAvgP99',
  'dbRedoRateMaxP50',
  'isIsvCotsApplication',
  'isCompatibleWithMinimumVersion',
  'isCOTSApplicationCompatibleWithMinimumSupportedVersion',
  'osLevelAccessRequired',
  'systemAccessRequired',
  'preferLicenseIncluded',
  'isReadReplicaRequired',
  'preferEnterpriseEdition',
  'minimalCutoverDowntimeRequired',
  'preferGoldenGate',
  'targetAWSRegion',
  'tags',
  'included',
  'assessmentStatus',
  'assessmentStatusReason',
  'assessmentErrorCode',
  'assessmentEventTrail',
  'recTargetPlatform',
  'recTargetVersion',
  'recIsUpgradeRequired',
  'recUpgradeNotes',
  'recEdition',
  'recMigrationStrategy',
  'recInstanceType',
  'recInstanceVcpu',
  'recInstanceMemoryGib',
  'recPricingYearlyUSD',
  'recPricingRi1yrFullUpfrontYearlyUSD',
  'recPricingRi3yrFullUpfrontYearlyUSD',
  'recPricingRi3yrPartialUpfrontYearlyUSD',
]);

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Minimal valid base record with only required fields */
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

/** Extract annotation keys (keys not in the known schema) from a record */
function getAnnotationKeys(record: Record<string, unknown>): Set<string> {
  const keys = new Set<string>();
  for (const key of Object.keys(record)) {
    if (!KNOWN_SCHEMA_KEYS.has(key)) {
      keys.add(key);
    }
  }
  return keys;
}

// ─── Arbitraries ─────────────────────────────────────────────────────────────

/** Generates a valid annotation field key that doesn't collide with known schema keys */
const annotationKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,29}$/)
  .filter(
    (s) =>
      !KNOWN_SCHEMA_KEYS.has(s) &&
      s !== '__proto__' &&
      s !== 'constructor' &&
      s !== 'prototype',
  );

/** Generates a random annotation field value (JSON-safe string) */
const annotationValueArb = fc.string({ minLength: 0, maxLength: 50 });

/** Generates a map of unique annotation key-value pairs */
const annotationMapArb = (
  minSize = 0,
  maxSize = 8,
): fc.Arbitrary<Map<string, string>> =>
  fc
    .array(fc.tuple(annotationKeyArb, annotationValueArb), {
      minLength: minSize,
      maxLength: maxSize,
    })
    .map((pairs) => {
      const map = new Map<string, string>();
      for (const [k, v] of pairs) {
        if (!map.has(k)) map.set(k, v);
      }
      return map;
    });

/** Builds a record from the base record plus annotation fields */
function buildRecord(
  annotations: Map<string, string>,
): Record<string, unknown> {
  const record: Record<string, unknown> = { ...BASE_RECORD };
  for (const [k, v] of annotations) {
    record[k] = v;
  }
  return record;
}

/**
 * Simulates the persistence round-trip:
 * record → JSON.stringify → JSON.parse → InventoryRecordSchema.parse()
 */
function roundTrip(record: Record<string, unknown>): IInventoryRecord {
  const json = JSON.stringify(record);
  const parsed = JSON.parse(json);
  return InventoryRecordSchema.parse(parsed);
}

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 4: Annotation field round-trip persistence', () => {
  it('annotation fields survive JSON round-trip through schema parsing', () => {
    /**
     * Validates: Requirements 4.1, 4.3
     *
     * For any inventory record with annotation fields, serializing to JSON,
     * deserializing, and parsing through InventoryRecordSchema should
     * preserve all annotation field keys and values exactly.
     */
    fc.assert(
      fc.property(annotationMapArb(1, 8), (annotations) => {
        const original = buildRecord(annotations);
        const restored = roundTrip(original);
        const restoredRecord = restored as Record<string, unknown>;

        // Every annotation field should be preserved with the same value
        for (const [key, value] of annotations) {
          expect(restoredRecord[key]).toBe(value);
        }

        // The set of annotation keys should match exactly
        const restoredAnnotationKeys = getAnnotationKeys(restoredRecord);
        expect(restoredAnnotationKeys).toEqual(new Set(annotations.keys()));
      }),
      { numRuns: 100 },
    );
  });

  it('records with no annotation fields have no annotation keys after round-trip', () => {
    /**
     * Validates: Requirements 4.2
     *
     * A record with no annotation fields should have no annotation keys
     * after the round-trip, confirming that removed (absent) fields do
     * not reappear.
     */
    fc.assert(
      fc.property(fc.constant(null), () => {
        const original = { ...BASE_RECORD };
        const restored = roundTrip(original);
        const restoredAnnotationKeys = getAnnotationKeys(
          restored as Record<string, unknown>,
        );
        expect(restoredAnnotationKeys.size).toBe(0);
      }),
      { numRuns: 100 },
    );
  });

  it('removed annotation fields do not reappear after round-trip', () => {
    /**
     * Validates: Requirements 4.2
     *
     * Given a record with annotation fields, if some fields are removed
     * (omitted from the record) before persistence, they should not appear
     * after the round-trip.
     */
    fc.assert(
      fc.property(
        annotationMapArb(2, 8),
        fc.integer({ min: 1 }),
        (annotations, removeCountRaw) => {
          const keys = [...annotations.keys()];
          const removeCount = (removeCountRaw % (keys.length - 1)) + 1; // remove at least 1, keep at least 1
          const removedKeys = keys.slice(0, removeCount);
          const keptKeys = keys.slice(removeCount);

          // Build record with only the kept annotation fields
          const keptAnnotations = new Map<string, string>();
          for (const k of keptKeys) {
            keptAnnotations.set(k, annotations.get(k)!);
          }
          const record = buildRecord(keptAnnotations);

          const restored = roundTrip(record);
          const restoredRecord = restored as Record<string, unknown>;

          // Removed keys should not be present
          for (const key of removedKeys) {
            expect(restoredRecord).not.toHaveProperty(key);
          }

          // Kept keys should be present with correct values
          for (const key of keptKeys) {
            expect(restoredRecord[key]).toBe(annotations.get(key));
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('known schema fields are preserved alongside annotation fields after round-trip', () => {
    /**
     * Validates: Requirements 4.1, 4.3
     *
     * The round-trip should preserve both known schema fields and annotation
     * fields without interference.
     */
    fc.assert(
      fc.property(annotationMapArb(0, 8), (annotations) => {
        const original = buildRecord(annotations);
        const restored = roundTrip(original);
        const restoredRecord = restored as Record<string, unknown>;

        // Known fields from the base record should be preserved
        expect(restoredRecord['dbIdentifier']).toBe(
          BASE_RECORD['dbIdentifier'],
        );
        expect(restoredRecord['clusterName']).toBe(BASE_RECORD['clusterName']);
        expect(restoredRecord['included']).toBe(BASE_RECORD['included']);
        expect(restoredRecord['targetAWSRegion']).toBe(
          BASE_RECORD['targetAWSRegion'],
        );

        // Annotation fields should also be preserved
        for (const [key, value] of annotations) {
          expect(restoredRecord[key]).toBe(value);
        }
      }),
      { numRuns: 100 },
    );
  });
});
