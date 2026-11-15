/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Format a duration between two timestamps as a human-readable string
 * using up to two units for readability (e.g. "1y 2mo", "3d 5h", "2m 30s", "1s 234ms").
 *
 * @param startedAt - ISO timestamp or Date for the start time
 * @param finishedAt - ISO timestamp or Date for the end time (defaults to now if omitted)
 * @returns Human-readable duration string
 */
export function formatDuration(
  startedAt: string | Date,
  finishedAt?: string | Date | null,
): string {
  const start =
    typeof startedAt === 'string'
      ? new Date(startedAt).getTime()
      : startedAt.getTime();
  const end = finishedAt
    ? typeof finishedAt === 'string'
      ? new Date(finishedAt).getTime()
      : finishedAt.getTime()
    : Date.now();

  let remaining = Math.max(0, end - start);

  // Define time units from largest to smallest
  const units: Array<{ label: string; ms: number }> = [
    { label: 'y', ms: 365.25 * 24 * 60 * 60 * 1000 },
    { label: 'mo', ms: 30.44 * 24 * 60 * 60 * 1000 },
    { label: 'w', ms: 7 * 24 * 60 * 60 * 1000 },
    { label: 'd', ms: 24 * 60 * 60 * 1000 },
    { label: 'h', ms: 60 * 60 * 1000 },
    { label: 'm', ms: 60 * 1000 },
    { label: 's', ms: 1000 },
  ];

  // Collect up to 2 non-zero units
  const parts: string[] = [];

  for (const unit of units) {
    if (parts.length >= 2) break;

    const count = Math.floor(remaining / unit.ms);
    if (count > 0) {
      parts.push(`${count}${unit.label}`);
      remaining -= count * unit.ms;
    }
  }

  return parts.length > 0 ? parts.join(' ') : '<1s';
}
