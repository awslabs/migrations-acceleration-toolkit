/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `MAT_AUTHZ_MODE` is resolved at module load, so each case imports the module
 * fresh with the environment stubbed — the pattern `service-token.test.ts`
 * established.
 */
async function loadMode(explicit?: string) {
  vi.resetModules();
  vi.stubEnv('MAT_AUTHZ_MODE', explicit ?? '');
  const { MAT_AUTHZ_MODE } = await import('./host.js');
  return MAT_AUTHZ_MODE;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('MAT_AUTHZ_MODE', () => {
  it('enforces by default', async () => {
    // The whole design turns on this one value: a deployment that sets nothing must
    // *deny*, because shipping a permission model that quietly allows everything is
    // worse than having none (R9). It shipped as `audit` for the soak (O6); this
    // assertion is what stops it drifting back.
    expect(await loadMode()).toBe('enforce');
  });

  it('honours each mode an operator can ask for', async () => {
    expect(await loadMode('enforce')).toBe('enforce');
    expect(await loadMode('audit')).toBe('audit');
    // `off` stays reachable on purpose: it is the last resort for an operator who
    // has locked themselves out in a way the mat-admins group mapping cannot fix.
    expect(await loadMode('off')).toBe('off');
  });

  it('falls back to enforcing when the value is not a mode', async () => {
    // A typo must not disable authorization. `MAT_AUTHZ_MODE=enfore` is the
    // realistic accident, and it has to fail closed.
    expect(await loadMode('enfore')).toBe('enforce');
    expect(await loadMode('Enforce')).toBe('enforce');
    expect(await loadMode('true')).toBe('enforce');
    expect(await loadMode('  ')).toBe('enforce');
  });
});
