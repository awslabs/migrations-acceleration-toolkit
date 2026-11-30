/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { matchesRoutePattern } from './match-route-pattern';

describe('matchesRoutePattern', () => {
  it('matches a static path against itself', () => {
    expect(matchesRoutePattern('/tasks', '/tasks')).toBe(true);
    expect(matchesRoutePattern('/tasks', '/dashboards')).toBe(false);
  });

  it('matches the root pattern only against the root path', () => {
    expect(matchesRoutePattern('/', '/')).toBe(true);
    expect(matchesRoutePattern('/tasks', '/')).toBe(false);
    expect(matchesRoutePattern('/nowhere-in-particular', '/')).toBe(false);
  });

  it('compares static segments case-insensitively, as the old matcher did', () => {
    expect(matchesRoutePattern('/Tasks', '/tasks')).toBe(true);
    expect(matchesRoutePattern('/tasks', '/TASKS')).toBe(true);
  });

  it('takes exactly one segment for a $param', () => {
    expect(matchesRoutePattern('/tasks/token-1', '/tasks/$token')).toBe(true);
    expect(
      matchesRoutePattern('/engines/mat-database', '/engines/$engineId'),
    ).toBe(true);
  });

  it('captures several params in one pattern', () => {
    expect(
      matchesRoutePattern(
        '/workflows/wf-1/versions/3',
        '/workflows/$workflowId/versions/$version',
      ),
    ).toBe(true);
    expect(
      matchesRoutePattern(
        '/workflows/wf-1/versions',
        '/workflows/$workflowId/versions/$version',
      ),
    ).toBe(false);
  });

  it('needs the whole path to match, so it does not match sub-paths', () => {
    // The old matcher needed `fuzzy: true` for this, which no caller asked for.
    expect(
      matchesRoutePattern(
        '/migrations/abc/execution',
        '/migrations/$executionId',
      ),
    ).toBe(false);
    expect(matchesRoutePattern('/tasks/token-1', '/tasks')).toBe(false);
  });

  it('ignores a trailing slash', () => {
    expect(matchesRoutePattern('/tasks/', '/tasks')).toBe(true);
  });

  it('cannot tell a static route from a param, which is why order matters', () => {
    // Exactly the trap documented on the helper: on its own this reads "create"
    // as an id, so callers list `/migrations/create` before the param pattern.
    expect(
      matchesRoutePattern('/migrations/create', '/migrations/$executionId'),
    ).toBe(true);
    expect(
      matchesRoutePattern('/migrations/create', '/migrations/create'),
    ).toBe(true);
  });
});
