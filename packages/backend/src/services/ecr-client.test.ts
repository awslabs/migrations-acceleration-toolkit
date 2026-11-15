/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ecrSend = vi.fn();
const tagSend = vi.fn();

vi.mock('@aws-sdk/client-ecr', () => {
  class DescribeImagesCommand {
    constructor(public input: Record<string, unknown>) {}
  }
  class DescribeRepositoriesCommand {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    ECRClient: class {
      send = ecrSend;
    },
    DescribeImagesCommand,
    DescribeRepositoriesCommand,
  };
});

vi.mock('@aws-sdk/client-resource-groups-tagging-api', () => {
  class GetResourcesCommand {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    ResourceGroupsTaggingAPIClient: class {
      send = tagSend;
    },
    GetResourcesCommand,
  };
});

const { listMatEngineImages } = await import('./ecr-client.js');

const REPO_URI = '1234.dkr.ecr.ap-southeast-2.amazonaws.com/database-engine';

function image(tags: string[] | undefined, digest: string) {
  return {
    imageTags: tags,
    imageDigest: digest,
    imagePushedAt: new Date('2026-08-04T06:53:00.000Z'),
    imageSizeInBytes: 100,
  };
}

describe('listMatEngineImages', () => {
  beforeEach(() => {
    ecrSend.mockReset();
    tagSend.mockReset();
  });

  it('follows nextToken so images beyond the first page are not lost', async () => {
    // The regression this exists for: DescribeImages caps at 100 images per
    // call and does not order by push date, so the newest builds sat on a later
    // page and vanished from the engine version list.
    tagSend.mockResolvedValue({
      ResourceTagMappingList: [
        {
          ResourceARN:
            'arn:aws:ecr:ap-southeast-2:1234:repository/database-engine',
        },
      ],
      PaginationToken: '',
    });

    ecrSend.mockImplementation((command) => {
      if (command.constructor.name === 'DescribeRepositoriesCommand') {
        return Promise.resolve({
          repositories: [
            { repositoryName: 'database-engine', repositoryUri: REPO_URI },
          ],
        });
      }
      // Page 1 holds only the old build; the current one is on page 2.
      if (!command.input.nextToken) {
        return Promise.resolve({
          imageDetails: [image(['0.12.5'], 'sha256:old')],
          nextToken: 'page-2',
        });
      }
      return Promise.resolve({
        imageDetails: [image(['0.14.0', 'latest'], 'sha256:new')],
        nextToken: undefined,
      });
    });

    const images = await listMatEngineImages();

    expect(images.map((i) => i.tag).sort()).toEqual([
      '0.12.5',
      '0.14.0',
      'latest',
    ]);
    expect(images.find((i) => i.tag === 'latest')?.fullName).toBe(
      `${REPO_URI}:latest`,
    );
  });

  it('skips untagged images', async () => {
    // Re-pointing a moving tag leaves untagged layers behind; they are not
    // selectable versions and must not appear as blank entries.
    tagSend.mockResolvedValue({
      ResourceTagMappingList: [
        {
          ResourceARN:
            'arn:aws:ecr:ap-southeast-2:1234:repository/database-engine',
        },
      ],
      PaginationToken: '',
    });

    ecrSend.mockImplementation((command) => {
      if (command.constructor.name === 'DescribeRepositoriesCommand') {
        return Promise.resolve({
          repositories: [
            { repositoryName: 'database-engine', repositoryUri: REPO_URI },
          ],
        });
      }
      return Promise.resolve({
        imageDetails: [
          image(undefined, 'sha256:orphan'),
          image(['0.14.0'], 'sha256:new'),
        ],
        nextToken: undefined,
      });
    });

    const images = await listMatEngineImages();

    expect(images).toHaveLength(1);
    expect(images[0].tag).toBe('0.14.0');
  });

  it('follows the tagging API PaginationToken across pages', async () => {
    // A truncated first page would drop a whole engine from discovery.
    let call = 0;
    tagSend.mockImplementation(() => {
      call += 1;
      return call === 1
        ? Promise.resolve({
            ResourceTagMappingList: [
              {
                ResourceARN:
                  'arn:aws:ecr:ap-southeast-2:1234:repository/core-engine',
              },
            ],
            PaginationToken: 'more',
          })
        : Promise.resolve({
            ResourceTagMappingList: [
              {
                ResourceARN:
                  'arn:aws:ecr:ap-southeast-2:1234:repository/database-engine',
              },
            ],
            PaginationToken: '',
          });
    });

    ecrSend.mockImplementation((command) => {
      if (command.constructor.name === 'DescribeRepositoriesCommand') {
        expect(command.input.repositoryNames).toEqual([
          'core-engine',
          'database-engine',
        ]);
        return Promise.resolve({ repositories: [] });
      }
      return Promise.resolve({ imageDetails: [] });
    });

    await listMatEngineImages();

    expect(tagSend).toHaveBeenCalledTimes(2);
  });

  it('returns nothing when no engine repositories are tagged', async () => {
    tagSend.mockResolvedValue({
      ResourceTagMappingList: [],
      PaginationToken: '',
    });

    await expect(listMatEngineImages()).resolves.toEqual([]);
    expect(ecrSend).not.toHaveBeenCalled();
  });
});
