/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history
 *
 * Property 5: Field history filtering correctness
 * Property 6: History entry display contains required information
 * Property 7: Manual-edit indicator correctness
 *
 * Validates: Requirements 4.2, 4.3, 4.4, 5.1, 5.2, 5.4
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type {
  IRevisionHistory,
  IRevisionMetadata,
  IRecordChangeEntry,
  IFieldChangeEntry,
  EditSource,
} from '@mat/engine-database-api';
import {
  filterFieldHistory,
  formatHistoryEntry,
  getEditSourceLabel,
  hasManualEdit,
} from './revision-history-utils';

// ─── Arbitraries ─────────────────────────────────────────────────────────────

const fieldKeyArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9]{0,14}$/);

const fieldChangeArb: fc.Arbitrary<IFieldChangeEntry> = fc.record({
  fieldKey: fieldKeyArb,
  previousValue: fc.string({ maxLength: 20 }),
  newValue: fc.string({ maxLength: 20 }),
});

const recordChangeArb: fc.Arbitrary<IRecordChangeEntry> = fc.record({
  recordIndex: fc.nat({ max: 20 }),
  dbIdentifier: fc.string({ minLength: 1, maxLength: 15 }),
  changes: fc.array(fieldChangeArb, { minLength: 1, maxLength: 5 }),
});

const editSourceArb: fc.Arbitrary<EditSource> = fc.constantFrom(
  'manual' as const,
  'file_upload' as const,
  'assessment' as const,
);

const isoDatetimeArb = fc
  .date({
    min: new Date('2020-01-01T00:00:00.000Z'),
    max: new Date('2030-12-31T23:59:59.000Z'),
    noInvalidDate: true,
  })
  .map((d) => d.toISOString());

const revisionMetadataArb: fc.Arbitrary<IRevisionMetadata> = fc.record({
  revisionId: fc.uuid(),
  timestamp: isoDatetimeArb,
  editSource: editSourceArb,
  comment: fc
    .string({ minLength: 1, maxLength: 30 })
    .filter((s) => s.trim().length > 0),
  recordChanges: fc.array(recordChangeArb, { minLength: 1, maxLength: 5 }),
});

const revisionHistoryArb: fc.Arbitrary<IRevisionHistory> = fc
  .tuple(
    fc.uuid(),
    fc.array(revisionMetadataArb, { minLength: 0, maxLength: 10 }),
  )
  .map(([migrationId, entries]) => ({ migrationId, entries }));

// ─── Property 5: Field history filtering correctness ─────────────────────────

describe('Property 5: Field history filtering correctness', () => {
  it('filter returns exactly the entries whose recordChanges contain a matching recordIndex and fieldKey', () => {
    /**
     * **Validates: Requirements 4.2**
     *
     * For any revision history, record index, and field key, filtering
     * the history should return exactly the entries whose recordChanges
     * contain a RecordChangeEntry for that record index with a
     * FieldChangeEntry for that field key, and no others.
     */
    fc.assert(
      fc.property(
        revisionHistoryArb,
        fc.nat({ max: 20 }),
        fieldKeyArb,
        (history, recordIndex, fieldKey) => {
          const result = filterFieldHistory(history, recordIndex, fieldKey);

          // Reference implementation: manually filter
          const expected = history.entries.filter((entry) =>
            entry.recordChanges.some(
              (rc) =>
                rc.recordIndex === recordIndex &&
                rc.changes.some((c) => c.fieldKey === fieldKey),
            ),
          );

          // Same length
          expect(result.length).toBe(expected.length);

          // Same entries in same order
          for (let i = 0; i < result.length; i++) {
            expect(result[i].revisionId).toBe(expected[i].revisionId);
          }

          // Every returned entry actually matches
          for (const entry of result) {
            const matches = entry.recordChanges.some(
              (rc) =>
                rc.recordIndex === recordIndex &&
                rc.changes.some((c) => c.fieldKey === fieldKey),
            );
            expect(matches).toBe(true);
          }

          // No entry in the original history that matches is missing
          for (const entry of history.entries) {
            const matches = entry.recordChanges.some(
              (rc) =>
                rc.recordIndex === recordIndex &&
                rc.changes.some((c) => c.fieldKey === fieldKey),
            );
            if (matches) {
              expect(
                result.some((r) => r.revisionId === entry.revisionId),
              ).toBe(true);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Property 6: History entry display contains required information ─────────

describe('Property 6: History entry display contains required information', () => {
  it('formatted output contains source label, comment, previous value, new value, and timestamp', () => {
    /**
     * **Validates: Requirements 4.3, 4.4**
     *
     * For any RevisionMetadata entry and any FieldChangeEntry within it,
     * the formatted display string should contain: the edit source label
     * ("Manual edit" or "File upload"), the comment text, the previous
     * value, the new value, and the timestamp.
     */
    fc.assert(
      fc.property(revisionMetadataArb, (entry) => {
        // Pick the first recordChange and first change for testing
        const rc = entry.recordChanges[0];
        const change = rc.changes[0];

        const formatted = formatHistoryEntry(
          entry,
          rc.recordIndex,
          change.fieldKey,
        );

        // Must contain the edit source label
        const expectedLabel = getEditSourceLabel(entry.editSource);
        expect(formatted).toContain(expectedLabel);

        // Must contain the comment
        expect(formatted).toContain(entry.comment);

        // Must contain previous and new values
        expect(formatted).toContain(String(change.previousValue ?? ''));
        expect(formatted).toContain(String(change.newValue ?? ''));

        // Must contain the timestamp
        expect(formatted).toContain(entry.timestamp);
      }),
      { numRuns: 100 },
    );
  });
});

// ─── Property 7: Manual-edit indicator correctness ───────────────────────────

describe('Property 7: Manual-edit indicator correctness', () => {
  it('hasManualEdit returns true iff a manual edit exists for the field+record', () => {
    /**
     * **Validates: Requirements 5.1, 5.2, 5.4**
     *
     * For any revision history, record index, and field key, the
     * manual-edit indicator should be shown if and only if there exists
     * at least one entry with editSource === 'manual' that contains a
     * change for that field+record. Fields edited only via file_upload
     * should not show the indicator.
     */
    fc.assert(
      fc.property(
        revisionHistoryArb,
        fc.nat({ max: 20 }),
        fieldKeyArb,
        (history, recordIndex, fieldKey) => {
          const result = hasManualEdit(history, recordIndex, fieldKey);

          // Reference: manually check whether any manual-edit entry
          // contains a change for this field+record
          const expected = history.entries.some(
            (entry) =>
              entry.editSource === 'manual' &&
              entry.recordChanges.some(
                (rc) =>
                  rc.recordIndex === recordIndex &&
                  rc.changes.some((c) => c.fieldKey === fieldKey),
              ),
          );

          expect(result).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('returns false when all edits for the field+record are file_upload only', () => {
    /**
     * **Validates: Requirements 5.4**
     *
     * Generate histories where all entries are file_upload, verify
     * hasManualEdit always returns false.
     */
    const fileUploadOnlyMetadataArb: fc.Arbitrary<IRevisionMetadata> =
      fc.record({
        revisionId: fc.uuid(),
        timestamp: isoDatetimeArb,
        editSource: fc.constant('file_upload' as const),
        comment: fc
          .string({ minLength: 1, maxLength: 30 })
          .filter((s) => s.trim().length > 0),
        recordChanges: fc.array(recordChangeArb, {
          minLength: 1,
          maxLength: 5,
        }),
      });

    const fileUploadOnlyHistoryArb: fc.Arbitrary<IRevisionHistory> = fc
      .tuple(
        fc.uuid(),
        fc.array(fileUploadOnlyMetadataArb, { minLength: 1, maxLength: 10 }),
      )
      .map(([migrationId, entries]) => ({ migrationId, entries }));

    fc.assert(
      fc.property(
        fileUploadOnlyHistoryArb,
        fc.nat({ max: 20 }),
        fieldKeyArb,
        (history, recordIndex, fieldKey) => {
          expect(hasManualEdit(history, recordIndex, fieldKey)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
