/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { mergeEngineData } from './merge-engine-data';

const ECR = '669409472121.dkr.ecr.ap-southeast-2.amazonaws.com';

function version(v: string, tag = v) {
  return {
    tag,
    version: v,
    dockerImageName: `${ECR}/database-engine:${tag}`,
    created: '2026-08-04T06:53:00.000Z',
  };
}

function discoveredImage(
  overrides: Partial<Parameters<typeof mergeEngineData>[0][number]> = {},
) {
  return {
    name: 'database-engine',
    dockerImageName: `${ECR}/database-engine:latest`,
    tag: 'latest',
    version: '0.14.0',
    created: '2026-08-04T06:53:00.000Z',
    size: 100,
    versions: [version('0.14.0', 'latest'), version('0.12.5')],
    ...overrides,
  } as Parameters<typeof mergeEngineData>[0][number];
}

function registeredEngine(
  overrides: Partial<Parameters<typeof mergeEngineData>[1][number]> = {},
) {
  return {
    id: 'abc',
    name: 'mat-database',
    version: '0.12.5',
    createdAt: '2026-07-31T10:38:30.260Z',
    dockerImageName: `${ECR}/database-engine:0.12.5`,
    status: 'ready',
    containerStatus: 'running',
    ...overrides,
  } as Parameters<typeof mergeEngineData>[1][number];
}

describe('mergeEngineData', () => {
  it('offers an upgrade when a newer version exists', () => {
    // The case this exists for: an engine stranded on an old pin must surface a
    // way forward.
    const [card] = mergeEngineData([discoveredImage()], [registeredEngine()]);

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade?.version).toBe('0.14.0');
    expect(card.upgrade?.dockerImageName).toBe(`${ECR}/database-engine:latest`);
  });

  it('offers no upgrade when registered on the newest image reference', () => {
    const [card] = mergeEngineData(
      [discoveredImage()],
      [
        registeredEngine({
          dockerImageName: `${ECR}/database-engine:latest`,
          version: '0.14.0',
        }),
      ],
    );

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade).toBeUndefined();
  });

  it('offers no upgrade to an engine tracking the moving tag', () => {
    // An engine on `latest` is current by construction, even though the newest
    // entry may be listed under a semver tag. Without this it would be told to
    // "upgrade" to the image it is already running.
    const [card] = mergeEngineData(
      [
        discoveredImage({
          tag: 'latest',
          versions: [version('0.14.0', 'latest'), version('0.12.5')],
        }),
      ],
      [
        registeredEngine({
          dockerImageName: `${ECR}/database-engine:latest`,
          // Stale record: discovery has not yet refreshed the reported version.
          version: 'latest',
        }),
      ],
    );

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade).toBeUndefined();
  });

  it('offers no upgrade when the reported version already matches the newest', () => {
    // Pinned to a build-specific tag of the same build discovery calls newest.
    const [card] = mergeEngineData(
      [discoveredImage()],
      [
        registeredEngine({
          dockerImageName: `${ECR}/database-engine:0.14.0-6-g51c8220`,
          version: '0.14.0',
        }),
      ],
    );

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade).toBeUndefined();
  });

  it('matches by repository, not by exact image reference', () => {
    // Registered on a build-specific tag while discovery reports `latest`.
    const [card] = mergeEngineData(
      [discoveredImage()],
      [
        registeredEngine({
          dockerImageName: `${ECR}/database-engine:0.12.5-7-gdabdb70`,
          version: '0.12.5',
        }),
      ],
    );

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade?.version).toBe('0.14.0');
  });

  it('offers no upgrade when discovery found no image for the engine', () => {
    // e.g. the image was pruned from the registry.
    const [card] = mergeEngineData([], [registeredEngine()]);

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade).toBeUndefined();
  });

  it('does not mistake a registry host port for a tag', () => {
    const [card] = mergeEngineData(
      [
        discoveredImage({
          name: 'database-engine',
          dockerImageName: 'localhost:5000/database-engine:latest',
          tag: 'latest',
          versions: [
            {
              tag: 'latest',
              version: '0.14.0',
              dockerImageName: 'localhost:5000/database-engine:latest',
              created: '2026-08-04T06:53:00.000Z',
            },
          ],
        }),
      ],
      [
        registeredEngine({
          dockerImageName: 'localhost:5000/database-engine:latest',
          version: '0.14.0',
        }),
      ],
    );

    if (card.type !== 'registered') throw new Error('expected registered card');
    expect(card.upgrade).toBeUndefined();
  });

  it('still hides the discovered card for an already-registered engine', () => {
    // Guards the pre-existing dedupe.
    const cards = mergeEngineData([discoveredImage()], [registeredEngine()]);

    expect(cards).toHaveLength(1);
    expect(cards[0].type).toBe('registered');
  });

  it('keeps discovered cards for engines that are not registered', () => {
    const cards = mergeEngineData([discoveredImage()], []);

    expect(cards).toHaveLength(1);
    expect(cards[0].type).toBe('discovered');
  });
});
