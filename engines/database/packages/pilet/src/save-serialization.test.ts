/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: dynamic-annotation-fields, Property 3: Save serialization reflects annotation field state
 *
 * Property-based tests for the handleSave annotation field serialization logic.
 * Validates: Requirements 1.2, 2.2, 3.2
 *
 * The handleSave logic under test:
 * 1. Start from the original record
 * 2. Remove all original annotation keys
 * 3. Add back each entry from annotationFields state with trimmed key and current value
 *
 * This test extracts the pure data-transformation core of handleSave so it can
 * be verified without React component rendering.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { KNOWN_FIELD_KEYS, getAnnotationFieldKeys } from './inventory-fields';

// ─── Types ───────────────────────────────────────────────────────────────────

/** Mirrors the AnnotationFieldEntry interface from EditInventoryModal */
interface AnnotationFieldEntry {
  key: string;
  value: string;
  isNew: boolean;
}

// ─── System Under Test ───────────────────────────────────────────────────────

/**
 * Pure-function equivalent of the annotation-field portion of handleSave
 * in EditInventoryModal. Given an original record and the current
 * annotationFields state, produces the updated record.
 */
function applyAnnotationFieldSave(
  originalRecord: Record<string, unknown>,
  annotationFields: AnnotationFieldEntry[],
): Record<string, unknown> {
  const updated = { ...originalRecord };

  // Remove all original annotation keys from the record
  const originalAnnKeys = getAnnotationFieldKeys([originalRecord as never]);
  for (const key of originalAnnKeys) {
    delete updated[key];
  }

  // Add back annotation fields from the current annotationFields state
  for (const entry of annotationFields) {
    const trimmedKey = entry.key.trim();
    if (trimmedKey) {
      updated[trimmedKey] = entry.value;
    }
  }

  return updated;
}

// ─── Arbitraries ─────────────────────────────────────────────────────────────

/**
 * Object.prototype member names (`toString`, `valueOf`, `hasOwnProperty`, …).
 * These are excluded from generated annotation keys because they are inherited
 * on every object: assertions like `expect(record).not.toHaveProperty(key)`
 * walk the prototype chain and would see the inherited member even after the
 * own key is deleted. They are not realistic annotation field names.
 */
const OBJECT_PROTOTYPE_KEYS = new Set(
  Object.getOwnPropertyNames(Object.prototype),
);

/** Generates a valid annotation field key that doesn't collide with known fields */
const annotationKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-zA-Z0-9_-]{1,30}$/)
  .filter(
    (s) =>
      s.trim().length > 0 &&
      !KNOWN_FIELD_KEYS.has(s.trim()) &&
      !OBJECT_PROTOTYPE_KEYS.has(s.trim()) &&
      s !== '__proto__' &&
      s !== 'constructor' &&
      s !== 'prototype',
  );

/** Generates a random annotation field value */
const annotationValueArb = fc.string({ minLength: 0, maxLength: 50 });

/** Generates an AnnotationFieldEntry with proper typing */
const annotationEntryArb: fc.Arbitrary<AnnotationFieldEntry> = fc
  .tuple(annotationKeyArb, annotationValueArb, fc.boolean())
  .map(([key, value, isNew]): AnnotationFieldEntry => ({ key, value, isNew }));

/** Generates a list of annotation entries with unique trimmed keys */
const uniqueAnnotationEntriesArb: fc.Arbitrary<AnnotationFieldEntry[]> = fc
  .array(annotationEntryArb, { minLength: 0, maxLength: 10 })
  .map((entries) => {
    const seen = new Set<string>();
    return entries.filter((e) => {
      const trimmed = e.key.trim();
      if (seen.has(trimmed)) return false;
      seen.add(trimmed);
      return true;
    });
  });

/** Minimal base record with only required known fields */
const baseRecord: Record<string, unknown> = {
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

/**
 * Generates a record with random original annotation fields.
 * Returns both the record and the original annotation keys for verification.
 */
const recordWithAnnotationsArb = uniqueAnnotationEntriesArb.map((entries) => {
  const record = { ...baseRecord };
  const originalAnnotationKeys: string[] = [];
  for (const entry of entries) {
    const trimmed = entry.key.trim();
    record[trimmed] = entry.value;
    originalAnnotationKeys.push(trimmed);
  }
  return { record, originalAnnotationKeys };
});

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 3: Save serialization reflects annotation field state', () => {
  it('output record contains exactly the annotation fields in the current state', () => {
    /**
     * Validates: Requirements 1.2
     *
     * For any original record with annotation fields and any final annotation
     * field state, the saved record should contain exactly those annotation
     * fields with their current values.
     */
    fc.assert(
      fc.property(
        recordWithAnnotationsArb,
        uniqueAnnotationEntriesArb,
        ({ record }, finalAnnotationFields) => {
          const result = applyAnnotationFieldSave(
            record,
            finalAnnotationFields,
          );

          // Every annotation field in the state should appear in the result
          for (const entry of finalAnnotationFields) {
            const trimmedKey = entry.key.trim();
            if (trimmedKey) {
              expect(result[trimmedKey]).toBe(entry.value);
            }
          }

          // The annotation keys on the result should be exactly those from the state
          const resultAnnotationKeys = getAnnotationFieldKeys([
            result as never,
          ]);
          const expectedKeys = new Set(
            finalAnnotationFields
              .map((e) => e.key.trim())
              .filter((k) => k.length > 0),
          );
          expect(new Set(resultAnnotationKeys)).toEqual(expectedKeys);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('removed fields are absent and surviving fields are present after save', () => {
    /**
     * Validates: Requirements 2.2, 3.2
     *
     * Generate a record with original annotation fields, then split them into
     * "kept" and "removed" subsets. The save output should contain only the
     * kept fields with potentially edited values.
     */
    fc.assert(
      fc.property(
        recordWithAnnotationsArb,
        fc.double({ min: 0, max: 1, noNaN: true }),
        annotationValueArb,
        ({ record, originalAnnotationKeys }, removeFraction, newValue) => {
          // Decide which keys to keep vs remove based on the random fraction
          const removeCount = Math.floor(
            originalAnnotationKeys.length * removeFraction,
          );
          const removedKeys = originalAnnotationKeys.slice(0, removeCount);
          const keptKeys = originalAnnotationKeys.slice(removeCount);

          // Build the final annotation field state: kept fields with edited values
          const finalState: AnnotationFieldEntry[] = keptKeys.map((key) => ({
            key,
            value: newValue,
            isNew: false,
          }));

          const result = applyAnnotationFieldSave(record, finalState);

          // Removed keys should not be present
          for (const key of removedKeys) {
            expect(result).not.toHaveProperty(key);
          }

          // Kept keys should be present with the new value
          for (const key of keptKeys) {
            expect(result[key]).toBe(newValue);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('newly added annotation fields appear in the output record', () => {
    /**
     * Validates: Requirements 1.2
     *
     * For any original record (with no annotation fields), adding new
     * annotation field entries should result in those fields appearing
     * in the saved record.
     */
    fc.assert(
      fc.property(uniqueAnnotationEntriesArb, (newEntries) => {
        // Start with a clean base record (no annotation fields)
        const record = { ...baseRecord };

        const finalState: AnnotationFieldEntry[] = newEntries.map((e) => ({
          ...e,
          isNew: true,
        }));

        const result = applyAnnotationFieldSave(record, finalState);

        for (const entry of finalState) {
          const trimmedKey = entry.key.trim();
          if (trimmedKey) {
            expect(result[trimmedKey]).toBe(entry.value);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('known fields on the original record are never removed by annotation field operations', () => {
    /**
     * Validates: Requirements 1.2, 2.2
     *
     * The save logic should only touch annotation fields. Known fields
     * from the original record must remain intact regardless of what
     * annotation field operations are applied.
     */
    fc.assert(
      fc.property(
        recordWithAnnotationsArb,
        uniqueAnnotationEntriesArb,
        ({ record }, finalAnnotationFields) => {
          const result = applyAnnotationFieldSave(
            record,
            finalAnnotationFields,
          );

          // Every known field key from the original record should still be present
          for (const key of Object.keys(baseRecord)) {
            expect(result).toHaveProperty(key);
            expect(result[key]).toBe(record[key]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('whitespace-padded keys are trimmed before being written to the record', () => {
    /**
     * Validates: Requirements 3.2 (trimming on save)
     *
     * Keys with leading/trailing whitespace should be trimmed before being
     * written to the record, matching the handleSave behavior.
     */
    fc.assert(
      fc.property(
        annotationKeyArb,
        annotationValueArb,
        fc.stringMatching(/^[ \t]{1,3}$/),
        fc.stringMatching(/^[ \t]{1,3}$/),
        (key, value, leadingWs, trailingWs) => {
          const paddedKey = leadingWs + key + trailingWs;
          const trimmedKey = key.trim();

          const state: AnnotationFieldEntry[] = [
            { key: paddedKey, value, isNew: true },
          ];

          const result = applyAnnotationFieldSave({ ...baseRecord }, state);

          // The trimmed key should be present with the correct value
          expect(result[trimmedKey]).toBe(value);
        },
      ),
      { numRuns: 100 },
    );
  });
});
