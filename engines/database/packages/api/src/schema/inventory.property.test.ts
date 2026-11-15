/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: dynamic-annotation-fields, Property 5: mergeRecordPreservingAssessment preserves annotation fields
 *
 * Property-based tests verifying that mergeRecordPreservingAssessment:
 * - Preserves all annotation fields from the incoming record
 * - Does not carry over annotation fields from the existing record that are absent on incoming
 *
 * Validates: Requirements 4.4
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  mergeRecordPreservingAssessment,
  PROTECTED_ASSESSMENT_FIELDS,
  type IInventoryRecord,
} from './inventory.js';

// ─── Known schema keys (extracted from InventoryRecordSchema) ────────────────

/**
 * All keys explicitly defined in InventoryRecordSchema.
 * Annotation fields are any keys NOT in this set.
 */
const KNOWN_SCHEMA_KEYS = new Set<string>([
  'dbIdentifier',
  'clusterName',
  'cdbName',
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

/**
 * Object.prototype member names (`toString`, `valueOf`, `hasOwnProperty`, …).
 * Excluded from generated annotation keys because they are inherited on every
 * object: `expect(record).not.toHaveProperty(key)` walks the prototype chain
 * and would see the inherited member even after the own key is dropped. They
 * are not realistic annotation field names.
 */
const OBJECT_PROTOTYPE_KEYS = new Set(
  Object.getOwnPropertyNames(Object.prototype),
);

/** Generates a valid annotation field key that doesn't collide with known schema keys */
const annotationKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,29}$/)
  .filter(
    (s) =>
      !KNOWN_SCHEMA_KEYS.has(s) &&
      !PROTECTED_ASSESSMENT_FIELDS.has(s) &&
      !OBJECT_PROTOTYPE_KEYS.has(s) &&
      s !== '__proto__' &&
      s !== 'constructor' &&
      s !== 'prototype',
  );

/** Generates a random annotation field value */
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

/** Builds an IInventoryRecord from the base record plus annotation fields */
function buildRecord(annotations: Map<string, string>): IInventoryRecord {
  const record: Record<string, unknown> = { ...BASE_RECORD };
  for (const [k, v] of annotations) {
    record[k] = v;
  }
  return record as IInventoryRecord;
}

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 5: mergeRecordPreservingAssessment preserves annotation fields', () => {
  it('all annotation fields from incoming are present on the merged result', () => {
    /**
     * Validates: Requirements 4.4
     *
     * For any existing and incoming records with annotation fields,
     * every annotation field on the incoming record must appear on the
     * merged result with the same value.
     */
    fc.assert(
      fc.property(
        annotationMapArb(0, 8),
        annotationMapArb(0, 8),
        (existingAnnotations, incomingAnnotations) => {
          const existing = buildRecord(existingAnnotations);
          const incoming = buildRecord(incomingAnnotations);

          const result = mergeRecordPreservingAssessment(existing, incoming);
          const resultRecord = result as Record<string, unknown>;

          // Every annotation field from incoming must be on the result
          for (const [key, value] of incomingAnnotations) {
            expect(resultRecord[key]).toBe(value);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('annotation fields on existing but absent from incoming are dropped', () => {
    /**
     * Validates: Requirements 4.4
     *
     * For any existing record with annotation fields and any incoming record,
     * annotation fields that are on existing but NOT on incoming must not
     * appear on the merged result.
     */
    fc.assert(
      fc.property(
        annotationMapArb(1, 8),
        annotationMapArb(0, 8),
        (existingAnnotations, incomingAnnotations) => {
          const existing = buildRecord(existingAnnotations);
          const incoming = buildRecord(incomingAnnotations);

          const result = mergeRecordPreservingAssessment(existing, incoming);
          const resultRecord = result as Record<string, unknown>;

          // Annotation keys on existing but absent from incoming should be dropped
          for (const key of existingAnnotations.keys()) {
            if (!incomingAnnotations.has(key)) {
              expect(resultRecord).not.toHaveProperty(key);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('the set of annotation keys on the result equals exactly the incoming annotation keys', () => {
    /**
     * Validates: Requirements 4.4
     *
     * The merged result's annotation keys should be exactly the set of
     * annotation keys from the incoming record — no more, no less.
     */
    fc.assert(
      fc.property(
        annotationMapArb(0, 8),
        annotationMapArb(0, 8),
        (existingAnnotations, incomingAnnotations) => {
          const existing = buildRecord(existingAnnotations);
          const incoming = buildRecord(incomingAnnotations);

          const result = mergeRecordPreservingAssessment(existing, incoming);

          const resultAnnotationKeys = getAnnotationKeys(
            result as Record<string, unknown>,
          );
          const expectedAnnotationKeys = new Set(incomingAnnotations.keys());

          expect(resultAnnotationKeys).toEqual(expectedAnnotationKeys);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('protected assessment fields from existing are preserved regardless of annotation changes', () => {
    /**
     * Validates: Requirements 4.4
     *
     * mergeRecordPreservingAssessment should restore protected assessment
     * fields from the existing record. This must hold true regardless of
     * what annotation fields are on either record.
     */
    fc.assert(
      fc.property(
        annotationMapArb(0, 8),
        annotationMapArb(0, 8),
        (existingAnnotations, incomingAnnotations) => {
          const existing = buildRecord(existingAnnotations);
          // Add some assessment fields to existing
          (existing as Record<string, unknown>)['assessmentStatus'] =
            'completed';
          (existing as Record<string, unknown>)['recTargetPlatform'] =
            'Aurora PostgreSQL';

          const incoming = buildRecord(incomingAnnotations);

          const result = mergeRecordPreservingAssessment(existing, incoming);

          // Protected assessment fields from existing must be preserved
          expect(result.assessmentStatus).toBe('completed');
          expect(result.recTargetPlatform).toBe('Aurora PostgreSQL');
        },
      ),
      { numRuns: 100 },
    );
  });
});
