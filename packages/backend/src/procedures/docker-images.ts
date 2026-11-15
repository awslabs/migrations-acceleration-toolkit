/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IS_AWS_DEPLOYMENT } from ':mat/common';
import { listMatEngineImages } from '../services/docker-client.js';
import { listMatEngineImages as listMatEngineImagesFromEcr } from '../services/ecr-client.js';
import { groupEngineImages } from '../services/engine-images.js';
import { EngineImageSchema } from '../schema/index.js';
import { publicProcedure } from '../init.js';
import { z } from 'zod';

/**
 * List available engine Docker images, one entry per engine.
 *
 * Discovery surfaces each engine image under multiple tags (semver + `latest`).
 * This collapses those into a single card-friendly entry that defaults to the
 * latest build while still exposing the real version and any pinned versions.
 */
export const listDockerImages = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'docker_images_list',
      description: 'List available Docker images with "mat-engines" prefix',
    },
  })
  .output(
    z.object({
      images: z.array(EngineImageSchema),
    }),
  )
  .query(async () => {
    const rawImages = IS_AWS_DEPLOYMENT
      ? await listMatEngineImagesFromEcr()
      : await listMatEngineImages();

    return { images: groupEngineImages(rawImages) };
  });
