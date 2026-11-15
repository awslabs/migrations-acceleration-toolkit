/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

export interface IIpv4Range {
  readonly first: number;
  readonly last: number;
  readonly prefixLength: number;
}

const CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(
  (cidr) => parseIpv4Cidr(cidr)!,
);

/** Only a range written as its first address, such as 10.1.0.0/16. */
export function parseIpv4Cidr(cidr: string): IIpv4Range | undefined {
  const match = CIDR_RE.exec(cidr.trim());
  if (!match) return undefined;
  const octets = match.slice(1, 5).map(Number);
  const prefixLength = Number(match[5]);
  if (octets.some((octet) => octet > 255) || prefixLength > 32) {
    return undefined;
  }
  const first = octets.reduce((address, octet) => address * 256 + octet, 0);
  const size = 2 ** (32 - prefixLength);
  if (first % size !== 0) return undefined;
  return { first, last: first + size - 1, prefixLength };
}

export function isPrivateIpv4Range(range: IIpv4Range): boolean {
  return PRIVATE_RANGES.some(
    (privateRange) =>
      range.first >= privateRange.first && range.last <= privateRange.last,
  );
}

export function ipv4RangesOverlap(a: IIpv4Range, b: IIpv4Range): boolean {
  return a.first <= b.last && b.first <= a.last;
}
