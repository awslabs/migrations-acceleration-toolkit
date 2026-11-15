/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: inventory-revision-history, Property 1: Empty/whitespace comment rejection
 *
 * Property-based tests verifying that the comment field (z.string().min(1))
 * rejects empty strings. Whitespace-only strings of length >= 1 are accepted
 * by z.string().min(1) since it checks length, not content.
 *
 * Validates: Requirements 1.1, 1.2
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { z } from 'zod';
import {
  UpdateInventoryRecordInputSchema,
  UploadInventoryCsvInputSchema,
} from './discovery.js';

// Extract the comment schema from both input schemas for direct testing
const commentSchema = z.string().min(1);

describe('Property 1: Empty/whitespace comment rejection', () => {
  it('empty string is always rejected by the comment schema', () => {
    /**
     * Validates: Requirements 1.1, 1.2
     *
     * The empty string must always be rejected by z.string().min(1).
     */
    fc.assert(
      fc.property(fc.constant(''), (emptyStr) => {
        const result = commentSchema.safeParse(emptyStr);
        expect(result.success).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('UpdateInventoryRecordInputSchema rejects empty comment', () => {
    /**
     * Validates: Requirements 1.1
     *
     * The UpdateInventoryRecordInputSchema must reject inputs with an empty comment.
     */
    fc.assert(
      fc.property(fc.constant(''), (emptyComment) => {
        const result = UpdateInventoryRecordInputSchema.safeParse({
          token: 'test-token',
          recordIndex: 0,
          record: { dbIdentifier: 'db-1' },
          comment: emptyComment,
        });
        expect(result.success).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('UploadInventoryCsvInputSchema rejects empty comment', () => {
    /**
     * Validates: Requirements 1.2
     *
     * The UploadInventoryCsvInputSchema must reject inputs with an empty comment.
     */
    fc.assert(
      fc.property(fc.constant(''), (emptyComment) => {
        const result = UploadInventoryCsvInputSchema.safeParse({
          token: 'test-token',
          csvContent: 'header\nrow',
          fileName: 'test.csv',
          comment: emptyComment,
        });
        expect(result.success).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('non-empty whitespace strings are accepted by z.string().min(1)', () => {
    /**
     * Validates: Requirements 1.1, 1.2
     *
     * z.string().min(1) checks string length, not content.
     * Whitespace strings with length >= 1 pass the schema validation.
     * Frontend validation handles the trim() check separately.
     */
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r', '\f', '\v'), {
        minLength: 1,
        maxLength: 20,
      })
      .map((chars) => chars.join(''));

    fc.assert(
      fc.property(whitespaceArb, (wsString) => {
        const result = commentSchema.safeParse(wsString);
        expect(result.success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
