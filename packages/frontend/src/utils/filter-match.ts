/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

// BPMN element names can embed newlines (`&#10;`) for multi-line labels, so
// collapse whitespace before comparing — otherwise `=` typed with spaces never
// matches a value stored with line breaks.
export function normalizeFilterValue(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function matchesFilterOperator(
  itemValue: string,
  operator: string | undefined,
  filterValue: string,
): boolean {
  const haystack = normalizeFilterValue(itemValue);
  const needle = normalizeFilterValue(filterValue);
  switch (operator) {
    case ':':
      return haystack.includes(needle);
    case '!:':
      return !haystack.includes(needle);
    case '=':
      return haystack === needle;
    case '!=':
      return haystack !== needle;
    default:
      return true;
  }
}
