/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * SSRF guard for collection completion callbacks.
 *
 * A collection callback URL is supplied by the caller and later used verbatim
 * in a server-side `fetch`. Without validation an attacker could point it at
 * internal-only endpoints — the cloud metadata service (169.254.169.254),
 * loopback, or private RFC 1918 ranges — and use the server as a confused
 * deputy. `assertCallbackUrlAllowed` rejects those targets before the request
 * is ever made.
 *
 * Two layers of defence:
 *  1. Scheme must be http/https.
 *  2. Host must not resolve to a loopback, link-local, or private address, and
 *     — when `MAT_CALLBACK_ALLOWED_HOSTS` is set — must be on that allowlist.
 *
 * The allowlist is the stronger control; the range checks are the safe default
 * for environments that have not configured one. Note that literal-IP checks
 * cannot catch a hostname that later resolves to a private address (DNS
 * rebinding); the allowlist is the defence against that and is recommended for
 * production.
 */

const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** Thrown when a callback URL fails validation. */
export class CallbackUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CallbackUrlError';
  }
}

/**
 * Hostnames that always denote the local host. IPv6 loopback and unspecified
 * addresses are handled by {@link isBlockedIpLiteral}.
 */
const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  '0.0.0.0',
  '::1',
  '[::1]',
  '::',
  '[::]',
]);

/** Parse the optional allowlist from the environment (comma-separated hosts). */
function getAllowedHosts(): ReadonlySet<string> | null {
  const raw = process.env.MAT_CALLBACK_ALLOWED_HOSTS;
  if (!raw) {
    return null;
  }
  const hosts = raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
  return hosts.length > 0 ? new Set(hosts) : null;
}

/**
 * Returns true if `hostname` is an IPv4/IPv6 literal that targets a loopback,
 * link-local, or private (RFC 1918 / unique-local) range — i.e. an address a
 * public callback should never legitimately need.
 */
function isBlockedIpLiteral(hostname: string): boolean {
  // Strip IPv6 brackets, if present, before matching.
  const host = hostname.replace(/^\[/, '').replace(/\]$/, '');

  // IPv4 dotted quad.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1, 5).map((o) => Number(o));
    if (octets.some((o) => o > 255)) {
      // Not a valid IPv4 literal; treat as a hostname elsewhere.
      return false;
    }
    const [a, b] = octets;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local (metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 0) return true; // 0.0.0.0/8 "this host"
    return false;
  }

  // IPv6 literal.
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::') return true; // loopback / unspecified
  if (lower.startsWith('fe80:')) return true; // link-local
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique-local fc00::/7
  // IPv4-mapped IPv6 in dotted form (e.g. ::ffff:127.0.0.1) — recurse on the
  // embedded IPv4.
  const mappedDotted = /::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(
    lower,
  );
  if (mappedDotted) {
    return isBlockedIpLiteral(mappedDotted[1]);
  }
  // IPv4-mapped IPv6 in hex form — the URL parser normalises ::ffff:127.0.0.1
  // to ::ffff:7f00:1. Decode the trailing 32 bits back to dotted IPv4.
  const mappedHex = /::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lower);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    const dotted = `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
    return isBlockedIpLiteral(dotted);
  }
  return false;
}

/**
 * Validates a caller-supplied callback URL, throwing {@link CallbackUrlError}
 * if it is malformed or points at a disallowed target.
 */
export function assertCallbackUrlAllowed(callback: string): void {
  let url: URL;
  try {
    url = new URL(callback);
  } catch {
    throw new CallbackUrlError(`Callback URL is not a valid URL: ${callback}`);
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new CallbackUrlError(
      `Callback URL scheme "${url.protocol}" is not allowed; use http or https`,
    );
  }

  const hostname = url.hostname.toLowerCase();

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new CallbackUrlError(
      `Callback URL host "${url.hostname}" targets the local host and is not allowed`,
    );
  }

  if (isBlockedIpLiteral(hostname)) {
    throw new CallbackUrlError(
      `Callback URL host "${url.hostname}" targets an internal address and is not allowed`,
    );
  }

  const allowedHosts = getAllowedHosts();
  if (allowedHosts && !allowedHosts.has(hostname)) {
    throw new CallbackUrlError(
      `Callback URL host "${url.hostname}" is not on the allowlist`,
    );
  }
}
