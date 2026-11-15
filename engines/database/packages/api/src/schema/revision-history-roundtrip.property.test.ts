/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history, Property 3: Revision metadata round-trip
 *
 * For any valid RevisionMetadata object, serializing it to JSON via
 * JSON.stringify, deserializing via JSON.parse, and parsing through
 * RevisionMetadataSchema should produce an object equivalent to the original.
 *
 * Validates: Requirements 6.5, 2.3, 2.4, 2.5
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  RevisionMetadataSchema,
  type IRevisionMetadata,
} from './revision-history.js';

// ─── Arbitraries ─────────────────────────────────────────────────────────────

/** Generates a valid UUID v4 string */
const uuidArb: fc.Arbitrary<string> = fc.uuid();

/** Generates a valid ISO 8601 datetime string */
const datetimeArb: fc.Arbitrary<string> = fc
  .integer({
    min: new Date('2020-01-01T00:00:00Z').getTime(),
    max: new Date('2030-12-31T23:59:59Z').getTime(),
  })
  .map((ms) => new Date(ms).toISOString());

/** Generates a valid edit source */
const editSourceArb = fc.constantFrom(
  'manual' as const,
  'file_upload' as const,
  'assessment' as const,
);

/** Generates a non-empty comment string */
const commentArb = fc
  .string({ minLength: 1, maxLength: 100 })
  .filter((s) => s.length >= 1);

/** Generates a JSON-safe value for field changes */
const jsonValueArb = fc.oneof(
  fc.string({ minLength: 0, maxLength: 30 }),
  fc.integer({ min: -10000, max: 10000 }),
  fc.boolean(),
  fc.constant(null),
  fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
);

/** Generates a FieldChangeEntry */
const fieldChangeEntryArb = fc.record({
  fieldKey: fc.string({ minLength: 1, maxLength: 30 }),
  previousValue: jsonValueArb,
  newValue: jsonValueArb,
});

/** Generates a RecordChangeEntry */
const recordChangeEntryArb = fc.record({
  recordIndex: fc.nat({ max: 100 }),
  dbIdentifier: fc.string({ minLength: 1, maxLength: 30 }),
  changes: fc.array(fieldChangeEntryArb, { minLength: 0, maxLength: 5 }),
});

/** Generates a valid RevisionMetadata object */
const revisionMetadataArb: fc.Arbitrary<IRevisionMetadata> = fc.record({
  revisionId: uuidArb,
  timestamp: datetimeArb,
  editSource: editSourceArb,
  comment: commentArb,
  recordChanges: fc.array(recordChangeEntryArb, { minLength: 0, maxLength: 5 }),
});

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 3: Revision metadata round-trip', () => {
  it('serializing to JSON, deserializing, and parsing through schema produces equivalent object', () => {
    /**
     * Validates: Requirements 6.5, 2.3, 2.4, 2.5
     *
     * For any valid RevisionMetadata, the JSON round-trip through the
     * schema should produce an equivalent object.
     */
    fc.assert(
      fc.property(revisionMetadataArb, (metadata) => {
        const serialized = JSON.stringify(metadata);
        const deserialized = JSON.parse(serialized);
        const parsed = RevisionMetadataSchema.parse(deserialized);

        expect(parsed.revisionId).toBe(metadata.revisionId);
        expect(parsed.timestamp).toBe(metadata.timestamp);
        expect(parsed.editSource).toBe(metadata.editSource);
        expect(parsed.comment).toBe(metadata.comment);
        expect(parsed.recordChanges.length).toBe(metadata.recordChanges.length);

        for (let i = 0; i < parsed.recordChanges.length; i++) {
          const parsedChange = parsed.recordChanges[i];
          const originalChange = metadata.recordChanges[i];
          expect(parsedChange.recordIndex).toBe(originalChange.recordIndex);
          expect(parsedChange.dbIdentifier).toBe(originalChange.dbIdentifier);
          expect(parsedChange.changes.length).toBe(
            originalChange.changes.length,
          );

          for (let j = 0; j < parsedChange.changes.length; j++) {
            const parsedField = parsedChange.changes[j];
            const originalField = originalChange.changes[j];
            expect(parsedField.fieldKey).toBe(originalField.fieldKey);
            expect(JSON.stringify(parsedField.previousValue)).toBe(
              JSON.stringify(originalField.previousValue),
            );
            expect(JSON.stringify(parsedField.newValue)).toBe(
              JSON.stringify(originalField.newValue),
            );
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
