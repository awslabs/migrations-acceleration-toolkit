/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Provisional throughput coefficients for the Q1 time-estimation model.
 * These are placeholder values pending team agreement; the model is
 * structured so the coefficients can be tuned later without changing call
 * sites or the decision logic in migration-decision.ts.
 */
const EXPORT_THROUGHPUT_GB_PER_MIN = 2;
const S3_TRANSFER_THROUGHPUT_GB_PER_MIN = 5;
const IMPORT_THROUGHPUT_GB_PER_MIN = 2;

/** Safety margin added on top of the raw time estimate before comparing against the cutover window. */
const CUTOVER_BUFFER_MINUTES = 30;

export function estimateExportTimeMinutes(dumpSizeGb: number): number {
  return dumpSizeGb / EXPORT_THROUGHPUT_GB_PER_MIN;
}

export function estimateS3TransferTimeMinutes(dumpSizeGb: number): number {
  return dumpSizeGb / S3_TRANSFER_THROUGHPUT_GB_PER_MIN;
}

export function estimateImportTimeMinutes(dumpSizeGb: number): number {
  return dumpSizeGb / IMPORT_THROUGHPUT_GB_PER_MIN;
}

export interface CutoverTimeEstimate {
  exportMinutes: number;
  s3TransferMinutes: number;
  importMinutes: number;
  estimatedMinutes: number;
  bufferMinutes: number;
  totalMinutes: number;
  fitsWithinWindow: boolean;
}

/**
 * Estimates whether a DataPump-only migration (Path A) fits within the
 * customer's allowed cutover downtime (§6.6.2 Q1). `dumpSizeGb` is the
 * per-schema dump size collected in Phase 1 (`dba_segments`-based
 * `storageUsedGb`, reused per §6.1.6).
 */
export function estimateCutoverFit(
  dumpSizeGb: number,
  cutoverWindowMinutes: number,
): CutoverTimeEstimate {
  const exportMinutes = estimateExportTimeMinutes(dumpSizeGb);
  const s3TransferMinutes = estimateS3TransferTimeMinutes(dumpSizeGb);
  const importMinutes = estimateImportTimeMinutes(dumpSizeGb);
  const estimatedMinutes = exportMinutes + s3TransferMinutes + importMinutes;
  const totalMinutes = estimatedMinutes + CUTOVER_BUFFER_MINUTES;

  return {
    exportMinutes,
    s3TransferMinutes,
    importMinutes,
    estimatedMinutes,
    bufferMinutes: CUTOVER_BUFFER_MINUTES,
    totalMinutes,
    fitsWithinWindow: totalMinutes <= cutoverWindowMinutes,
  };
}
