/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  estimateCutoverFit,
  estimateExportTimeMinutes,
  estimateImportTimeMinutes,
  estimateS3TransferTimeMinutes,
} from './export-time-estimation';

describe('export time estimation', () => {
  it('estimates export time proportional to dump size', () => {
    expect(estimateExportTimeMinutes(10)).toBe(5);
    expect(estimateExportTimeMinutes(100)).toBe(50);
  });

  it('estimates S3 transfer time proportional to dump size', () => {
    expect(estimateS3TransferTimeMinutes(10)).toBe(2);
  });

  it('estimates import time proportional to dump size', () => {
    expect(estimateImportTimeMinutes(10)).toBe(5);
  });

  describe('estimateCutoverFit', () => {
    it('fits within a generous window', () => {
      const fit = estimateCutoverFit(10, 120);
      expect(fit.fitsWithinWindow).toBe(true);
      expect(fit.totalMinutes).toBe(
        fit.exportMinutes + fit.s3TransferMinutes + fit.importMinutes + fit.bufferMinutes,
      );
    });

    it('does not fit within a tight window', () => {
      const fit = estimateCutoverFit(10000, 60);
      expect(fit.fitsWithinWindow).toBe(false);
    });

    it('is exactly at the boundary when totalMinutes equals the window', () => {
      // export=5, s3=2, import=5 => estimated=12, +30 buffer = 42
      const fit = estimateCutoverFit(10, 42);
      expect(fit.totalMinutes).toBe(42);
      expect(fit.fitsWithinWindow).toBe(true);
    });
  });
});
