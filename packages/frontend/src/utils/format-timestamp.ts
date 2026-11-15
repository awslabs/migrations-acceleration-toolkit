/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Format an ISO timestamp as a human-readable locale string.
 *
 * @param iso - ISO 8601 timestamp string
 * @returns Formatted date/time string using the browser's locale, or null if input is falsy
 */
export function formatTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleString();
}
