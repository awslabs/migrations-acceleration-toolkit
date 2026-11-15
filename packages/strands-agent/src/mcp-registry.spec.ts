/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { engineServerName, resolveEngineMcpUrl } from './mcp-registry.js';

// TRAEFIK_HOST is unset in the test environment, so these exercise the
// local-development branches.
describe('resolveEngineMcpUrl (no TRAEFIK_HOST)', () => {
  it('uses an absolute backend MCP URL as-is', () => {
    expect(
      resolveEngineMcpUrl('http://host.docker.internal:55002/mcp', 55002),
    ).toBe('http://host.docker.internal:55002/mcp');
  });

  it('falls back to the published host port for a relative URL', () => {
    expect(
      resolveEngineMcpUrl('/registered-engines/mat-core/mcp', 55002),
    ).toMatch(/^http:\/\/[^/]+:55002\/mcp$/);
  });

  it('returns undefined when the URL is relative and no host port is known', () => {
    expect(
      resolveEngineMcpUrl('/registered-engines/mat-core/mcp', undefined),
    ).toBeUndefined();
    expect(resolveEngineMcpUrl(undefined, undefined)).toBeUndefined();
  });
});

describe('engineServerName', () => {
  it('uses the engine name when it is short and free', () => {
    expect(engineServerName('mat-database', new Set(['mat-platform']))).toBe(
      'mat-database',
    );
  });

  it('replaces characters Bedrock does not allow in tool names', () => {
    expect(engineServerName('My Engine/v2', new Set())).toBe('My-Engine-v2');
  });

  it('caps the name so engine tool names stay under the 64 character limit', () => {
    const name = engineServerName(
      'bndVxoOeQ4wJCQ6J3fULx-gD14NisCn1Dt7PNhv4tBA',
      new Set(),
    );
    expect(name).toBe('bndVxoOeQ4wJCQ6J3fUL');
    expect(name.length).toBe(20);
  });

  it('suffixes a name that is already taken', () => {
    const taken = new Set(['mat-core', 'mat-core-2']);
    expect(engineServerName('mat-core', taken)).toBe('mat-core-3');
  });

  it('falls back to "engine" for an empty name', () => {
    expect(engineServerName('', new Set())).toBe('engine');
  });
});
