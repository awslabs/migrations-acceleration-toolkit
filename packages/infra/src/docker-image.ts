/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ecr from 'aws-cdk-lib/aws-ecr';

import { DockerImageAsset, Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { DockerImageName, ECRDeployment } from 'cdk-ecr-deployment';
import { FileSystem, RemovalPolicy, Tags } from 'aws-cdk-lib';

import { Construct } from 'constructs';

export interface DockerImageProps {
  name: string;
  directory: string;
  file: string;
  /**
   * Primary image tag — typically the resolved semver (e.g. "1.4.0").
   * The image is also pushed to `:latest` so deployment targets that pin
   * to latest continue to work.
   */
  tag: string;
  /** Build args forwarded to `docker build`. */
  buildArgs?: Record<string, string>;
  removalPolicy: RemovalPolicy;
  /**
   * Additional file/directory paths whose content should be included in the asset hash.
   * This ensures the Docker image is rebuilt when application bundles or config files change,
   * even though they are referenced via --build-context (not the Dockerfile directory).
   */
  extraHashPaths?: string[];
}

export class DockerImage extends Construct {
  public repository: ecr.Repository;
  /** The content hash of the Docker image asset. Changes when the image content changes. */
  public imageHash: string;

  constructor(scope: Construct, id: string, props: DockerImageProps) {
    super(scope, id);

    // Compute a combined fingerprint of all extra hash paths (files and directories).
    // This ensures CDK detects changes in bundle output and config files
    // that are outside the Docker build context.
    const extraHash = props.extraHashPaths
      ?.map((p) => FileSystem.fingerprint(p))
      .join('-');

    const imageAsset = new DockerImageAsset(this, 'image-asset', {
      directory: props.directory,
      file: props.file,
      platform: Platform.LINUX_ARM64,
      buildArgs: props.buildArgs,
      extraHash,
    });

    const ecrRepo = new ecr.Repository(this, 'ecr-repo', {
      repositoryName: props.name,
      removalPolicy: props.removalPolicy,
    });

    new ECRDeployment(this, 'ecr-deployment', {
      src: new DockerImageName(imageAsset.imageUri),
      dest: new DockerImageName(`${ecrRepo.repositoryUri}:${props.tag}`),
    });

    // `:latest` alias — re-pushed every deploy so existing pull configurations
    // (ECS task defs pinned to :latest, dev workflows) keep working when the
    // primary tag is a semver.
    if (props.tag !== 'latest') {
      new ECRDeployment(this, 'ecr-deployment-latest', {
        src: new DockerImageName(imageAsset.imageUri),
        dest: new DockerImageName(`${ecrRepo.repositoryUri}:latest`),
      });
    }

    this.repository = ecrRepo;
    this.imageHash = imageAsset.assetHash;
  }
}

export class EngineDockerImage extends DockerImage {
  constructor(scope: Construct, id: string, props: DockerImageProps) {
    super(scope, id, props);

    Tags.of(this).add('mat-engines', 'database');
  }
}
