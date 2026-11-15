/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import {
  compareVersions,
  groupEngineImages,
  parseImageRepo,
} from './engine-images.js';
import { DockerImage } from './docker-client.js';

function img(overrides: Partial<DockerImage>): DockerImage {
  return {
    name: 'mat-engines/core',
    tag: 'latest',
    fullName: 'mat-engines/core:latest',
    id: 'sha256:aaa',
    created: '2026-01-01T00:00:00.000Z',
    size: 100,
    ...overrides,
  };
}

describe('parseImageRepo', () => {
  it('strips a trailing tag', () => {
    expect(parseImageRepo('mat-engines/core:1.4.0')).toBe('mat-engines/core');
    expect(parseImageRepo('mat-engines/core:latest')).toBe('mat-engines/core');
  });

  it('keeps a bare repo with no tag', () => {
    expect(parseImageRepo('mat-engines/core')).toBe('mat-engines/core');
  });

  it('does not treat a registry host port as a tag', () => {
    expect(parseImageRepo('localhost:5000/mat-engines/core')).toBe(
      'localhost:5000/mat-engines/core',
    );
    expect(parseImageRepo('localhost:5000/mat-engines/core:1.4.0')).toBe(
      'localhost:5000/mat-engines/core',
    );
  });
});

describe('compareVersions', () => {
  it('orders by numeric precedence', () => {
    expect(compareVersions('1.4.0', '1.3.9')).toBeGreaterThan(0);
    expect(compareVersions('1.3.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });

  it('treats a prerelease build as older than the release', () => {
    expect(compareVersions('1.4.0-7-gabcd123', '1.4.0')).toBeLessThan(0);
    expect(compareVersions('1.4.0', '1.4.0-7-gabcd123')).toBeGreaterThan(0);
  });

  it('sorts newest-first when used as a descending comparator', () => {
    const sorted = ['1.2.0', '1.10.0', '1.3.0'].sort((a, b) =>
      compareVersions(b, a),
    );
    expect(sorted).toEqual(['1.10.0', '1.3.0', '1.2.0']);
  });
});

describe('groupEngineImages', () => {
  it('collapses a latest + semver pair into one entry with the real version', () => {
    const result = groupEngineImages([
      img({
        tag: 'latest',
        fullName: 'mat-engines/core:latest',
        version: '1.4.0', // label resolved locally
      }),
      img({
        tag: '1.4.0',
        fullName: 'mat-engines/core:1.4.0',
        version: '1.4.0',
      }),
    ]);

    expect(result).toHaveLength(1);
    const engine = result[0];
    expect(engine.tag).toBe('latest');
    expect(engine.dockerImageName).toBe('mat-engines/core:latest');
    expect(engine.version).toBe('1.4.0');
    expect(engine.versions).toHaveLength(1);
    expect(engine.versions[0]).toMatchObject({
      version: '1.4.0',
      // pinned option prefers the concrete semver tag over latest
      tag: '1.4.0',
      dockerImageName: 'mat-engines/core:1.4.0',
    });
  });

  it('recovers the latest version from a sibling tag when no label exists (ECR path)', () => {
    const result = groupEngineImages([
      img({
        tag: 'latest',
        fullName: 'mat-engines/core:latest',
        id: 'sha256:shared',
        version: undefined,
      }),
      img({
        tag: '2.1.0',
        fullName: 'mat-engines/core:2.1.0',
        id: 'sha256:shared',
        version: undefined,
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].version).toBe('2.1.0');
    expect(result[0].tag).toBe('latest');
  });

  it('exposes multiple pinned versions newest-first', () => {
    const result = groupEngineImages([
      img({
        tag: 'latest',
        fullName: 'mat-engines/core:latest',
        id: 'sha256:v3',
        version: '1.3.0',
      }),
      img({
        tag: '1.3.0',
        fullName: 'mat-engines/core:1.3.0',
        id: 'sha256:v3',
        version: '1.3.0',
      }),
      img({
        tag: '1.2.0',
        fullName: 'mat-engines/core:1.2.0',
        id: 'sha256:v2',
        version: '1.2.0',
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].version).toBe('1.3.0');
    expect(result[0].versions.map((v) => v.version)).toEqual([
      '1.3.0',
      '1.2.0',
    ]);
  });

  it('defaults to the highest semver when no latest tag exists', () => {
    const result = groupEngineImages([
      img({
        tag: '1.2.0',
        fullName: 'mat-engines/core:1.2.0',
        id: 'sha256:v2',
        version: '1.2.0',
      }),
      img({
        tag: '1.5.0',
        fullName: 'mat-engines/core:1.5.0',
        id: 'sha256:v5',
        version: '1.5.0',
      }),
    ]);

    expect(result).toHaveLength(1);
    // No latest tag: the default is the highest semver, not the first entry
    // in arbitrary insertion order (1.2.0 is listed first above).
    expect(result[0].version).toBe('1.5.0');
    expect(result[0].tag).toBe('1.5.0');
    expect(result[0].dockerImageName).toBe('mat-engines/core:1.5.0');
    expect(result[0].versions.map((v) => v.version)).toEqual([
      '1.5.0',
      '1.2.0',
    ]);
  });

  it('keeps distinct engines separate', () => {
    const result = groupEngineImages([
      img({
        name: 'mat-engines/core',
        tag: 'latest',
        fullName: 'mat-engines/core:latest',
        version: '1.0.0',
      }),
      img({
        name: 'mat-engines/database',
        tag: 'latest',
        fullName: 'mat-engines/database:latest',
        version: '2.0.0',
      }),
    ]);

    expect(result).toHaveLength(2);
    const repos = result.map((r) => r.name).sort();
    expect(repos).toEqual(['mat-engines/core', 'mat-engines/database']);
  });
});
