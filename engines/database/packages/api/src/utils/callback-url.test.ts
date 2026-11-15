/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the SSRF guard applied to collection callback URLs. Verifies
 * that internal/metadata targets are rejected, public hosts pass, and the
 * optional MAT_CALLBACK_ALLOWED_HOSTS allowlist tightens the check.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { assertCallbackUrlAllowed, CallbackUrlError } from './callback-url.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('assertCallbackUrlAllowed', () => {
  it('allows a normal public https URL', () => {
    expect(() =>
      assertCallbackUrlAllowed('https://mat.example.com/callback'),
    ).not.toThrow();
  });

  it('allows a public http URL', () => {
    expect(() =>
      assertCallbackUrlAllowed('http://mat.example.com/callback'),
    ).not.toThrow();
  });

  it('rejects a malformed URL', () => {
    expect(() => assertCallbackUrlAllowed('not a url')).toThrow(
      CallbackUrlError,
    );
  });

  it.each([
    ['file:///etc/passwd'],
    ['ftp://example.com/x'],
    ['gopher://example.com/x'],
  ])('rejects non-http(s) scheme %s', (url) => {
    expect(() => assertCallbackUrlAllowed(url)).toThrow(CallbackUrlError);
  });

  it.each([
    ['http://localhost/x'],
    ['http://localhost:3000/x'],
    ['http://127.0.0.1/x'],
    ['http://127.5.5.5/x'],
    ['http://0.0.0.0/x'],
    ['http://[::1]/x'],
  ])('rejects loopback/local host %s', (url) => {
    expect(() => assertCallbackUrlAllowed(url)).toThrow(CallbackUrlError);
  });

  it('rejects the cloud metadata service address', () => {
    expect(() =>
      assertCallbackUrlAllowed('http://169.254.169.254/latest/meta-data/'),
    ).toThrow(CallbackUrlError);
  });

  it.each([
    ['http://10.0.0.1/x'],
    ['http://10.255.255.255/x'],
    ['http://172.16.0.1/x'],
    ['http://172.31.255.255/x'],
    ['http://192.168.1.1/x'],
  ])('rejects private RFC 1918 address %s', (url) => {
    expect(() => assertCallbackUrlAllowed(url)).toThrow(CallbackUrlError);
  });

  it('allows a public IP that is outside the blocked ranges', () => {
    expect(() =>
      assertCallbackUrlAllowed('https://203.0.113.5/callback'),
    ).not.toThrow();
    // 172.15 and 172.32 are just outside the 172.16/12 private range.
    expect(() =>
      assertCallbackUrlAllowed('https://172.15.0.1/callback'),
    ).not.toThrow();
    expect(() =>
      assertCallbackUrlAllowed('https://172.32.0.1/callback'),
    ).not.toThrow();
  });

  it.each([
    ['http://[fe80::1]/x'],
    ['http://[fc00::1]/x'],
    ['http://[fd12:3456::1]/x'],
    ['http://[::ffff:127.0.0.1]/x'],
  ])('rejects internal IPv6 target %s', (url) => {
    expect(() => assertCallbackUrlAllowed(url)).toThrow(CallbackUrlError);
  });

  describe('with MAT_CALLBACK_ALLOWED_HOSTS', () => {
    it('allows a host on the allowlist', () => {
      vi.stubEnv('MAT_CALLBACK_ALLOWED_HOSTS', 'mat.example.com,other.example');
      expect(() =>
        assertCallbackUrlAllowed('https://mat.example.com/callback'),
      ).not.toThrow();
    });

    it('rejects a public host that is not on the allowlist', () => {
      vi.stubEnv('MAT_CALLBACK_ALLOWED_HOSTS', 'mat.example.com');
      expect(() =>
        assertCallbackUrlAllowed('https://evil.example.com/callback'),
      ).toThrow(CallbackUrlError);
    });

    it('is case-insensitive on the host', () => {
      vi.stubEnv('MAT_CALLBACK_ALLOWED_HOSTS', 'MAT.Example.com');
      expect(() =>
        assertCallbackUrlAllowed('https://mat.example.com/callback'),
      ).not.toThrow();
    });
  });
});
