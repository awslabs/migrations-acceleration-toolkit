/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { SequenceAdjustmentSchema } from './oracle-execution-tasks.js';

describe('SequenceAdjustmentSchema', () => {
  const base = {
    sequenceName: 'S.ORDERS_SEQ',
    missingOnTarget: false,
    adjusted: true,
  };

  it('keeps a value past 2^53 as written', () => {
    const parsed = SequenceAdjustmentSchema.parse({
      ...base,
      sourceLastNumber: '20261109123456001234',
      targetLastNumberBefore: '20261109123456001234',
      targetLastNumberAfter: '20261109123456001235',
    });
    expect(parsed.targetLastNumberAfter).toBe('20261109123456001235');
  });

  // UA3 parses the roster's copy again; an AF3 output written before the
  // numbers became strings must still read.
  it('still accepts the numbers an older output holds', () => {
    const result = SequenceAdjustmentSchema.safeParse({
      ...base,
      sourceLastNumber: 100,
      targetLastNumberBefore: 100,
      targetLastNumberAfter: 101,
    });
    expect(result.success).toBe(true);
  });
});
