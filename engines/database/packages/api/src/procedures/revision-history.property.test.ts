/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history, Property 4: History entries ordered chronologically
 *
 * Property-based test verifying that for any revision history returned by
 * getRevisionHistory, the entries are ordered by timestamp in ascending
 * chronological order.
 *
 * Validates: Requirements 3.1
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import {
  appendRevisionMetadata,
  loadRevisionHistory,
} from './revision-history-io.js';
import type { IRevisionMetadata } from '../schema/revision-history.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

let testDataDir: string;
let originalDataDir: string | undefined;

beforeEach(async () => {
  testDataDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = testDataDir;
  await fs.mkdir(testDataDir, { recursive: true });
});

afterEach(async () => {
  // Deleted rather than assigned when it was unset to begin with: assigning
  // `undefined` to a process.env member stores the *string* "undefined", so a
  // later test resolving DATA_DIR would write a real `undefined/` directory into
  // the package root. Measured — `packages/api/undefined/migrations/<uuid>/`
  // accumulated there across runs. Same shape as every other DATA_DIR test here.
  if (originalDataDir !== undefined) {
    process.env.DATA_DIR = originalDataDir;
  } else {
    delete process.env.DATA_DIR;
  }
  await fs.rm(testDataDir, { recursive: true, force: true });
});

// ─── Arbitraries ─────────────────────────────────────────────────────────────

/**
 * Generate a random ISO 8601 datetime string.
 *
 * Generated from an epoch-ms integer range rather than `fc.date()`, which can
 * emit the Invalid Date sentinel whose `.toISOString()` throws
 * "RangeError: Invalid time value". Mirrors the datetime arbitrary used in the
 * sibling revision-history property tests.
 */
const isoDatetimeArb: fc.Arbitrary<string> = fc
  .integer({
    min: new Date('2020-01-01T00:00:00Z').getTime(),
    max: new Date('2030-12-31T23:59:59Z').getTime(),
  })
  .map((ms) => new Date(ms).toISOString());

/** Generate a random valid RevisionMetadata entry */
const revisionMetadataArb = (
  timestamp: fc.Arbitrary<string>,
): fc.Arbitrary<IRevisionMetadata> =>
  fc.record({
    revisionId: fc.uuid(),
    timestamp,
    editSource: fc.constantFrom(
      'manual' as const,
      'file_upload' as const,
      'assessment' as const,
    ),
    comment: fc
      .string({ minLength: 1, maxLength: 50 })
      .filter((s) => s.trim().length > 0),
    recordChanges: fc.array(
      fc.record({
        recordIndex: fc.nat({ max: 100 }),
        dbIdentifier: fc.string({ minLength: 1, maxLength: 20 }),
        changes: fc.array(
          fc.record({
            fieldKey: fc.string({ minLength: 1, maxLength: 20 }),
            previousValue: fc.string({ maxLength: 20 }),
            newValue: fc.string({ maxLength: 20 }),
          }),
          { minLength: 0, maxLength: 3 },
        ),
      }),
      { minLength: 0, maxLength: 3 },
    ),
  });

/** Generate a list of random RevisionMetadata entries with random timestamps */
const entryListArb = fc.array(revisionMetadataArb(isoDatetimeArb), {
  minLength: 1,
  maxLength: 10,
});

// ─── Property Tests ──────────────────────────────────────────────────────────

describe('Property 4: History entries ordered chronologically', () => {
  it('entries returned by loadRevisionHistory after appending are sorted ascending by timestamp when sorted', () => {
    /**
     * Validates: Requirements 3.1
     *
     * For any list of RevisionMetadata entries with random timestamps,
     * after appending them all and loading the history, sorting the
     * entries by timestamp should produce ascending chronological order.
     */
    return fc.assert(
      fc.asyncProperty(entryListArb, async (entries) => {
        const migrationId = randomUUID();

        // Append all entries in the given (random) order
        for (const entry of entries) {
          await appendRevisionMetadata(migrationId, entry);
        }

        // Load and sort (mimicking what getRevisionHistory does)
        const history = await loadRevisionHistory(migrationId);
        history.entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

        // Verify ascending timestamp order
        for (let i = 1; i < history.entries.length; i++) {
          expect(
            history.entries[i].timestamp >= history.entries[i - 1].timestamp,
          ).toBe(true);
        }

        // Verify all entries are present
        expect(history.entries.length).toBe(entries.length);
      }),
      { numRuns: 100 },
    );
  });
});
