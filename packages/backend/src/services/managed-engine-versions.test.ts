/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { planManagedEngineVersionChanges } from './container-manager.js';

const ECR = '669409472121.dkr.ecr.ap-southeast-2.amazonaws.com';

function engine(id: string, dockerImageName: string) {
  return { id, dockerImageName };
}

describe('planManagedEngineVersionChanges', () => {
  it('repoints an engine pinned to a build-specific tag at the managed image', () => {
    // The regression this exists for: an engine registered against an immutable
    // `git describe` tag stayed on it across every later deploy.
    const changes = planManagedEngineVersionChanges(
      [engine('abc', `${ECR}/database-engine:0.12.5-7-gdabdb70`)],
      [`${ECR}/database-engine:latest`],
    );

    expect(changes).toEqual([
      {
        id: 'abc',
        from: `${ECR}/database-engine:0.12.5-7-gdabdb70`,
        to: `${ECR}/database-engine:latest`,
        version: 'latest',
      },
    ]);
  });

  it('leaves an engine already on its managed image alone', () => {
    expect(
      planManagedEngineVersionChanges(
        [engine('abc', `${ECR}/database-engine:latest`)],
        [`${ECR}/database-engine:latest`],
      ),
    ).toEqual([]);
  });

  it('ignores engines this deploy does not manage', () => {
    // A user-registered third-party engine must keep whatever version it was
    // pinned to — the deploy has no opinion about it.
    expect(
      planManagedEngineVersionChanges(
        [engine('abc', 'some-registry/third-party-engine:1.2.3')],
        [`${ECR}/database-engine:latest`],
      ),
    ).toEqual([]);
  });

  it('matches on repository, not on the tag', () => {
    const changes = planManagedEngineVersionChanges(
      [
        engine('db', `${ECR}/database-engine:0.12.5-7-gdabdb70`),
        engine('core', `${ECR}/core-engine:0.4.0`),
      ],
      [`${ECR}/database-engine:latest`, `${ECR}/core-engine:latest`],
    );

    expect(changes.map((c) => c.id)).toEqual(['db', 'core']);
  });

  it('does not mistake a registry host port for a tag', () => {
    // parseImageRepo must keep `localhost:5000/...` intact, or the repo match
    // silently fails and the engine is never reconciled.
    const changes = planManagedEngineVersionChanges(
      [engine('abc', 'localhost:5000/database-engine:0.12.5')],
      ['localhost:5000/database-engine:latest'],
    );

    expect(changes).toEqual([
      {
        id: 'abc',
        from: 'localhost:5000/database-engine:0.12.5',
        to: 'localhost:5000/database-engine:latest',
        version: 'latest',
      },
    ]);
  });

  it('returns nothing when no images are managed', () => {
    expect(
      planManagedEngineVersionChanges(
        [engine('abc', `${ECR}/database-engine:0.12.5`)],
        [],
      ),
    ).toEqual([]);
  });

  it('carries a pinned managed tag through as the version', () => {
    // Managed images are normally `:latest`, but a deploy could pin a semver;
    // the persisted version should follow the tag either way.
    const changes = planManagedEngineVersionChanges(
      [engine('abc', `${ECR}/database-engine:0.12.5`)],
      [`${ECR}/database-engine:0.14.0`],
    );

    expect(changes[0]).toMatchObject({
      to: `${ECR}/database-engine:0.14.0`,
      version: '0.14.0',
    });
  });
});
