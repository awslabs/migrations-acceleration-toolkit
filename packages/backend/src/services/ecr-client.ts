/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ecr from '@aws-sdk/client-ecr';
import * as rg from '@aws-sdk/client-resource-groups-tagging-api';

import { DockerImage } from './docker-client.js';

const region = process.env.AWS_REGION;
const ecrClient = new ecr.ECRClient({ region });
const tagClient = new rg.ResourceGroupsTaggingAPIClient({ region });

/**
 * List every tagged image in a repository.
 *
 * `DescribeImages` returns at most 100 images per call, and this repository
 * accumulates one image per build (plus untagged layers left behind when a
 * moving tag like `latest` is re-pointed). Without following `nextToken` the
 * newest builds fall off the end of the first page entirely — ECR does not
 * order results by push date — so recent versions silently vanish from the
 * engine version list while old ones remain.
 */
async function describeAllImages(
  repositoryName: string,
): Promise<ecr.ImageDetail[]> {
  const imageDetails: ecr.ImageDetail[] = [];
  let nextToken: string | undefined;

  do {
    const page = await ecrClient.send(
      new ecr.DescribeImagesCommand({ repositoryName, nextToken }),
    );
    imageDetails.push(...(page.imageDetails ?? []));
    nextToken = page.nextToken;
  } while (nextToken);

  return imageDetails;
}

/**
 * List every repository ARN tagged as a MAT engine.
 *
 * `GetResources` is paginated too: it returns a non-empty `PaginationToken`
 * when more results remain. Only two engine repositories exist today, so this
 * has not yet bitten, but a truncated first page would drop an entire engine
 * from discovery.
 */
async function listEngineRepositoryNames(): Promise<string[]> {
  const repoNames: string[] = [];
  let paginationToken: string | undefined;

  do {
    const repos = await tagClient.send(
      new rg.GetResourcesCommand({
        TagFilters: [{ Key: 'mat-engines' }],
        PaginationToken: paginationToken,
      }),
    );

    for (const mapping of repos.ResourceTagMappingList ?? []) {
      const name = mapping.ResourceARN?.split('/').slice(1).join('/');
      if (name) repoNames.push(name);
    }

    // An empty string (not undefined) signals the final page.
    paginationToken = repos.PaginationToken || undefined;
  } while (paginationToken);

  return repoNames;
}

async function listMatEngineImages(): Promise<DockerImage[]> {
  // get all mat-engines repositories
  const repoNames = await listEngineRepositoryNames();

  if (repoNames.length === 0) return [];

  const { repositories = [] } = await ecrClient.send(
    new ecr.DescribeRepositoriesCommand({ repositoryNames: repoNames }),
  );

  const images: DockerImage[] = [];

  for (const repo of repositories) {
    if (!repo.repositoryName) continue;
    const imageDetails = await describeAllImages(repo.repositoryName);

    for (const img of imageDetails) {
      for (const tag of img.imageTags ?? []) {
        images.push({
          name: repo.repositoryName ?? '',
          tag,
          fullName: `${repo.repositoryUri}:${tag}`,
          id: img.imageDigest ?? '',
          created: img.imagePushedAt?.toISOString() ?? '',
          size: img.imageSizeInBytes ?? 0,
        });
      }
    }
  }

  return images;
}

export { listMatEngineImages };
