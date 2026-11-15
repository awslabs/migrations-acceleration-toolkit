/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history, Property 8: Append accumulation invariant
 *
 * For any sequence of RevisionMetadata entries appended to a history file,
 * loading the history should return all appended entries in the order they
 * were appended, with no entries lost or duplicated.
 *
 * Validates: Requirements 6.4
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import type { IRevisionMetadata } from '../schema/revision-history.js';
import {
  loadRevisionHistory,
  appendRevisionMetadata,
} from './revision-history-io.js';

// ─── Arbitraries ─────────────────────────────────────────────────────────────

const uuidArb: fc.Arbitrary<string> = fc.uuid();

const datetimeArb: fc.Arbitrary<string> = fc
  .integer({
    min: new Date('2020-01-01T00:00:00Z').getTime(),
    max: new Date('2030-12-31T23:59:59Z').getTime(),
  })
  .map((ms) => new Date(ms).toISOString());

const editSourceArb = fc.constantFrom(
  'manual' as const,
  'file_upload' as const,
  'assessment' as const,
);

const commentArb = fc
  .string({ minLength: 1, maxLength: 50 })
  .filter((s) => s.length >= 1);

const jsonValueArb = fc.oneof(
  fc.string({ minLength: 0, maxLength: 20 }),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.constant(null),
);

const fieldChangeEntryArb = fc.record({
  fieldKey: fc.string({ minLength: 1, maxLength: 20 }),
  previousValue: jsonValueArb,
  newValue: jsonValueArb,
});

const recordChangeEntryArb = fc.record({
  recordIndex: fc.nat({ max: 50 }),
  dbIdentifier: fc.string({ minLength: 1, maxLength: 20 }),
  changes: fc.array(fieldChangeEntryArb, { minLength: 0, maxLength: 3 }),
});

const revisionMetadataArb: fc.Arbitrary<IRevisionMetadata> = fc.record({
  revisionId: uuidArb,
  timestamp: datetimeArb,
  editSource: editSourceArb,
  comment: commentArb,
  recordChanges: fc.array(recordChangeEntryArb, { minLength: 0, maxLength: 3 }),
});

const metadataSequenceArb = fc.array(revisionMetadataArb, {
  minLength: 1,
  maxLength: 8,
});

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 8: Append accumulation invariant', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
  });

  afterEach(async () => {
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('appending entries sequentially then loading returns all entries in order', async () => {
    /**
     * Validates: Requirements 6.4
     *
     * For any sequence of metadata entries appended to a history file,
     * loading the history should return all entries in append order.
     */
    await fc.assert(
      fc.asyncProperty(metadataSequenceArb, async (entries) => {
        const migrationId = randomUUID();

        for (const entry of entries) {
          await appendRevisionMetadata(migrationId, entry);
        }

        const history = await loadRevisionHistory(migrationId);

        expect(history.entries.length).toBe(entries.length);
        expect(history.migrationId).toBe(migrationId);

        for (let i = 0; i < entries.length; i++) {
          expect(history.entries[i].revisionId).toBe(entries[i].revisionId);
          expect(history.entries[i].timestamp).toBe(entries[i].timestamp);
          expect(history.entries[i].editSource).toBe(entries[i].editSource);
          expect(history.entries[i].comment).toBe(entries[i].comment);
          expect(JSON.stringify(history.entries[i].recordChanges)).toBe(
            JSON.stringify(entries[i].recordChanges),
          );
        }
      }),
      { numRuns: 100 },
    );
  });
});
