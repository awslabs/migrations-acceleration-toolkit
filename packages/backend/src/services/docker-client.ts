/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ENGINE_API_PORT,
  ENGINE_MCP_PORT,
  HOST_GATEWAY_NAME,
  MAT_NETWORK,
  networkStrategy,
} from './networking-strategy.js';
import {
  MOUNT_AWS_CREDENTIALS,
  TRAEFIK_API_PORT,
  TRAEFIK_MCP_PORT,
} from ':mat/common';

import Docker from 'dockerode';
import { engineEvents } from './engine-events.js';
import { getEcrAuthConfig } from './ecr-auth.js';
import { resolveEngineDataDir } from './engine-data-dir.js';

const docker = new Docker();

/**
 * The backend's settings each engine gets too, when the backend has them.
 * `MAT_CHAT_MODEL` is the Bedrock model engines run their AI features on (the
 * database engine's report prose and IaC agent), the same one the platform
 * chat agent uses.
 */
const ENGINE_PASS_THROUGH_ENV = [
  'AWS_REGION',
  'AWS_DEPLOYMENT',
  'MAT_CHAT_MODEL',
  'MAT_VPC_CIDR',
  'MAT_VPC_ID',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
];

/*
 * Ensures the mat-network bridge network exists, creating it if needed
 * The function is idempotent and is safe to be invoked multiple times
 * Traefik can only route traffic to other containers in the same network
 */
async function ensureMatNetwork(): Promise<void> {
  try {
    console.log(`Creating ${MAT_NETWORK} bridge network...`);
    await docker.createNetwork({
      Name: MAT_NETWORK,
      Driver: 'bridge',
      CheckDuplicate: true,
    });
    console.log(`Network ${MAT_NETWORK} is ready`);
  } catch (error) {
    // Docker returns a 409 when the network already exists
    if (
      error instanceof Error &&
      (error.message.includes('already exists') ||
        (error as { statusCode?: number }).statusCode === 409)
    ) {
      console.log(`${MAT_NETWORK} already exists, reusing`);
    } else {
      console.error(`Failed to create ${MAT_NETWORK}:`, error);
      throw error;
    }
  }
}

/*
 * Ensures the Traefik reverse proxy is running
 * Pulls the image if needed, creates and starts the container
 * Idempotent - can be invoked multiple times
 */
export async function startTraefik(): Promise<void> {
  console.log('Trying to start Traefik reverse proxy...');
  const traefikContainerName = 'mat-traefik';
  const traefikImageName = 'traefik:v3.6';

  await ensureMatNetwork();

  const existing = await getContainerByName(traefikContainerName);

  if (existing) {
    if (existing.State.toLowerCase() === 'running') {
      console.log('Traefik container is already running');
      return;
    }

    // container exists but not running, let's start it
    console.log(`Traefik contaier exists but is not running ${existing.State}`);
    try {
      console.log('Restarting existing Traefik container...');
      const container = docker.getContainer(existing.Id);
      await container.start();
      console.log('Traefik container started successfully');
    } catch (startError) {
      console.error('Failed to start Traefik container:', startError);
      throw startError;
    }
  }

  // pull image if not present on host
  const imageExists = await validateImage(traefikImageName);
  if (!imageExists) {
    console.log('Traefik image not found locally, pulling...');
    await pullImage(traefikImageName);
  }

  console.log('Creating Traefik container...');
  const container = await docker.createContainer({
    Image: traefikImageName,
    name: traefikContainerName,
    ExposedPorts: {
      [`${TRAEFIK_API_PORT}/tcp`]: {},
      [`${TRAEFIK_MCP_PORT}/tcp`]: {},
    },
    HostConfig: {
      PortBindings: {
        [`${TRAEFIK_API_PORT}/tcp`]: [{ HostPort: String(TRAEFIK_API_PORT) }],
        [`${TRAEFIK_MCP_PORT}/tcp`]: [{ HostPort: String(TRAEFIK_MCP_PORT) }],
      },
      Binds: ['/var/run/docker.sock:/var/run/docker.sock:ro'],
      RestartPolicy: { Name: 'unless-stopped' },
      // Traefik asks the backend whether each engine request may proceed
      // (middleware/engine-authz.ts). The backend container runs on the default bridge
      // network, so its *name* does not resolve here — the host gateway is the same route
      // engine containers already use to call the platform back.
      ExtraHosts: [`${HOST_GATEWAY_NAME}:host-gateway`],
    },
    Cmd: [
      '--providers.docker=true',
      '--providers.docker.exposedbydefault=false',
      `--providers.docker.network=${MAT_NETWORK}`,
      `--entrypoints.api.address=:${TRAEFIK_API_PORT}`,
      `--entrypoints.mcp.address=:${TRAEFIK_MCP_PORT}`,
      // Above the ALB idle timeout (300 s), see infra network.ts.
      '--entrypoints.api.transport.respondingTimeouts.idleTimeout=330s',
      '--entrypoints.mcp.transport.respondingTimeouts.idleTimeout=330s',
      '--ping=true',
      '--ping.entrypoint=api',
    ],
    NetworkingConfig: {
      EndpointsConfig: {
        'mat-network': {},
      },
    },
  });

  await container.start();
  console.log('Traefik reverse proxy container is running');
}

export async function getContainerByName(
  containerName: string,
): Promise<Docker.ContainerInfo | undefined> {
  try {
    const containers = await docker.listContainers({ all: true });
    const container = containers.find((x) =>
      x.Names.some((n) => n === containerName || n === `/${containerName}`),
    );

    if (container) {
      return container;
    }

    console.log(`Container with name ${containerName} not found.`);
    return undefined;
  } catch (e) {
    console.error(`Failed to list containers: `, e);
    return undefined;
  }
}

export async function getContainerInfo(
  containerId: string,
): Promise<Docker.ContainerInspectInfo | undefined> {
  try {
    const container = docker.getContainer(containerId);
    return await container.inspect();
  } catch (e) {
    console.error(`Failed to list containers: `, e);
    return undefined;
  }
}

export async function checkPortBindings(
  containerId: string,
  port: number,
  containerInfo?: Docker.ContainerInspectInfo,
): Promise<{ exposed: boolean; hostPort: number | null }> {
  containerInfo = containerInfo ?? (await getContainerInfo(containerId));

  const portBindings = containerInfo?.HostConfig?.PortBindings;
  const exposedPorts = containerInfo?.Config.ExposedPorts;
  const networkPorts = containerInfo?.NetworkSettings?.Ports;
  const portKey = `${port}/tcp`;

  const hasExposedPort = !!(exposedPorts && exposedPorts[portKey]);
  const portBinding = portBindings?.[portKey]?.[0];
  const networkPort = networkPorts?.[portKey]?.[0];
  const hasPortBinding = !!portBinding;

  // use NetworkSettings.Ports for actual assigned port, fallback to HostConfig
  const hostPortStr = networkPort?.HostPort || portBinding?.HostPort;
  const hostPort = hostPortStr ? parseInt(hostPortStr, 10) : null;

  return {
    exposed: hasPortBinding && hasExposedPort,
    hostPort: hasPortBinding && hasExposedPort ? hostPort : null,
  };
}

export async function pullAndRunImage(
  engineId: string,
  imageName: string,
  containerName: string,
): Promise<void> {
  try {
    console.log(
      `Starting docker deployment for engine ${engineId} with image ${imageName}`,
    );

    const imageExistsLocally = await validateImage(imageName);

    if (imageExistsLocally) {
      console.log(`Image ${imageName} exists locally, skipping pull`);
      engineEvents.emitProgressEvent({
        engineId,
        eventType: 'pulled',
        message: 'Docker image exists locally',
      });
    } else {
      // Image doesn't exist locally, try to pull from registry
      console.log(
        `Image ${imageName} not found locally, attempting to pull from registry`,
      );
      engineEvents.emitProgressEvent({
        engineId,
        eventType: 'pulling',
        message: `Pulling Docker image: ${imageName}`,
      });

      try {
        await pullImage(imageName);
        engineEvents.emitProgressEvent({
          engineId,
          eventType: 'pulled',
          message: 'Docker image pulled successfully',
        });
      } catch (pullError) {
        engineEvents.emitProgressEvent({
          engineId,
          eventType: 'pull_failed',
          message:
            'Image does not exist locally and failed to pull from registry',
          error:
            pullError instanceof Error ? pullError.message : 'Unknown error',
        });
        throw new Error(
          `Docker image ${imageName} does not exist locally and failed to pull from registry: ${pullError instanceof Error ? pullError.message : 'Unknown error'}`,
        );
      }
    }

    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'deploying',
      message: 'Deploying container...',
    });

    await networkStrategy.beforeCreate(ensureMatNetwork);

    await removeExistingContainer(containerName);

    const hostDataDir = resolveEngineDataDir(imageName, containerName);
    const containerConfig = generateDefaultContainerConfig(
      imageName,
      containerName,
      hostDataDir,
    );
    const containerId = await createContainerWithConfig(containerConfig);

    await startContainerById(containerId);

    if (networkStrategy.requiresPortBindingWait) {
      // Wait for port bindings to be established before reporting success.
      // Docker may take a moment to allocate host ports after container start.
      await waitForPortBindings(containerId, [
        ENGINE_API_PORT,
        ENGINE_MCP_PORT,
      ]);
    }

    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'running',
      message: 'Container is running',
    });
    console.log(`Successfully started container for engine ${engineId}`);
  } catch (e) {
    console.error('Failed to pull and run image: ', e);
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'deploy_failed',
      message: 'Failed to deploy container',
      error: e instanceof Error ? e.message : 'Unknown error',
    });
    throw e;
  }
}

async function validateImage(imageName: string): Promise<boolean> {
  try {
    console.log(`Validating image ${imageName}`);
    const image = docker.getImage(imageName);
    await image.inspect();
    return true;
  } catch (e) {
    console.error(`Failed to validate image ${imageName}: `, e);
    return false;
  }
}

async function pullImage(imageName: string): Promise<void> {
  try {
    console.log(`Pulling image: ${imageName}`);
    // ECR needs credentials on every pull. Without them the daemon falls back
    // to whatever `docker login` last wrote on the host, whose token expires
    // after 12 hours.
    const authconfig = await getEcrAuthConfig(imageName);
    const stream = await docker.pull(imageName, { authconfig });

    await new Promise((resolve, reject) => {
      docker.modem.followProgress(stream, (err, res) => {
        if (err) {
          reject(
            new Error(`Failed to pull image ${imageName}: ${err.message}`),
          );
        } else {
          console.log(`Successfully pulled image: ${imageName}`);
          resolve(res);
        }
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to pull image ${imageName}: ${message}`);
  }
}

export async function removeExistingContainer(
  containerName: string,
): Promise<void> {
  try {
    const existingContainer = await getContainerByName(containerName);

    if (existingContainer) {
      console.log(`Removing existing container: ${containerName}`);

      if (existingContainer.State === 'running') {
        await stopContainer(existingContainer.Id);
      }

      await removeContainer(existingContainer.Id);
      console.log(`Successfully removed existing container: ${containerName}`);
    }
  } catch (error) {
    console.warn(
      `Failed to remove existing container ${containerName}:`,
      error,
    );
  }
}

export async function stopContainer(containerId: string): Promise<void> {
  try {
    console.log(`Stopping container: ${containerId}`);
    const container = docker.getContainer(containerId);
    await container.stop({ t: 10 });
    console.log(`Successfully stopped container: ${containerId}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to stop container ${containerId}: ${message}`);
  }
}

async function removeContainer(containerId: string): Promise<void> {
  try {
    console.log(`Removing container: ${containerId}`);
    const container = docker.getContainer(containerId);
    await container.remove({ force: true });
    console.log(`Successfully removed container: ${containerId}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to remove container ${containerId}: ${message}`);
  }
}

async function createContainerWithConfig(
  containerConfig: Record<string, unknown>,
): Promise<string> {
  try {
    console.log(`Creating container with config: ${containerConfig.name}`);
    const container = await docker.createContainer(
      containerConfig as Docker.ContainerCreateOptions,
    );
    console.log(
      `Successfully created container ${containerConfig.name} with ID: ${container.id}`,
    );
    return container.id;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to create container with config: ${message}`);
  }
}

function generateDefaultContainerConfig(
  imageName: string,
  containerName: string,
  hostDataDir: string,
) {
  const binds: string[] = [`${hostDataDir}:/data`];

  // When MOUNT_AWS_CREDENTIALS is set, mount the host's ~/.aws directory into
  // the container so engines can use the developer's local AWS credentials.
  //
  // Skip this entirely under docker-outside-of-docker (MAT_DOCKER_HOST set):
  // the engine container is started by the HOST Docker daemon, which resolves
  // bind source paths against the host filesystem — but os.homedir() here is
  // the dev-container path (e.g. /home/node), which the host daemon can't see,
  // so the bind fails with "mounts denied: path is not shared from the host".
  // AWS credentials are already forwarded to the container via the AWS_* env
  // vars below, so the mount is redundant in that setup anyway.
  if (MOUNT_AWS_CREDENTIALS && !process.env.MAT_DOCKER_HOST) {
    const awsDir = path.join(os.homedir(), '.aws');
    if (fs.existsSync(awsDir)) {
      binds.push(`${awsDir}:/root/.aws:ro`);
      console.log(
        `[ContainerConfig] Mounting ${awsDir} into container (local dev)`,
      );
    } else {
      console.log(
        `[ContainerConfig] ~/.aws not found, skipping AWS credentials mount`,
      );
    }
  }

  const labels: Record<string, string> = {
    'migration-engine.name': containerName,
    'migration-engine.created': new Date().toISOString(),
    ...networkStrategy.labels(containerName),
  };

  const config: Record<string, unknown> = {
    Image: imageName,
    name: containerName,
    Env: [
      `ENGINE_NAME=${containerName}`,
      `NODE_ENV=production`,
      ...ENGINE_PASS_THROUGH_ENV.flatMap((name) =>
        process.env[name] ? [`${name}=${process.env[name]}`] : [],
      ),
    ],
    ExposedPorts: {
      [`${ENGINE_API_PORT}/tcp`]: {},
      [`${ENGINE_MCP_PORT}/tcp`]: {},
    },
    HostConfig: {
      RestartPolicy: { Name: 'unless-stopped' },
      Memory: 2048 * 1024 * 1024, //todo: allow override
      ...networkStrategy.hostConfig(),
      Binds: binds,
    },
    Labels: labels,
  };

  const netConfig = networkStrategy.networkingConfig();
  if (netConfig) {
    config.NetworkingConfig = netConfig;
  }

  return config;
}

async function startContainerById(containerId: string): Promise<void> {
  try {
    console.log(`Starting container: ${containerId}`);
    const container = docker.getContainer(containerId);
    await container.start();
    console.log(`Successfully started container: ${containerId}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to start container ${containerId}: ${message}`);
  }
}

/**
 * Wait for Docker port bindings to be established after container start.
 * Polls the container's NetworkSettings.Ports until all specified ports
 * have non-empty host port mappings.
 *
 * @param containerId - The container ID
 * @param ports - Array of container ports to wait for (e.g., [3000, 3001])
 * @param maxRetries - Maximum number of retries (default: 30)
 * @param retryDelayMs - Delay between retries in ms (default: 1000)
 */
async function waitForPortBindings(
  containerId: string,
  ports: number[],
  maxRetries = 30,
  retryDelayMs = 1000,
): Promise<void> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const containerInfo = await getContainerInfo(containerId);
    const networkPorts = containerInfo?.NetworkSettings?.Ports;

    if (networkPorts) {
      const allBound = ports.every((port) => {
        const portKey = `${port}/tcp`;
        const bindings = networkPorts[portKey];
        return (
          Array.isArray(bindings) &&
          bindings.length > 0 &&
          bindings[0]?.HostPort
        );
      });

      if (allBound) {
        console.log(
          `All port bindings established for container ${containerId} after ${attempt} attempt(s)`,
        );
        return;
      }
    }

    console.log(
      `Waiting for port bindings on container ${containerId}, attempt ${attempt}/${maxRetries}`,
    );
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }

  console.warn(
    `Port bindings not fully established for container ${containerId} after ${maxRetries} attempts. Proceeding anyway.`,
  );
}

export async function startContainer(containerName: string): Promise<void> {
  try {
    // look up container by name
    const container = await getContainerByName(containerName);

    if (container) {
      await docker.getContainer(container.Id).start();
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Unknown error';
    throw new Error(`Failed to start container ${containerName}: ${message}`);
  }
}

// ============================================================================
// Docker Image Discovery
// ============================================================================

/**
 * Represents a discovered Docker image with metadata
 */
export interface DockerImage {
  // Image identification
  name: string;
  tag: string;
  fullName: string; // name:tag

  // Metadata
  id: string; // Docker image ID
  created: string; // ISO datetime
  size: number; // Size in bytes

  // Optional metadata from image labels
  description?: string;
  version?: string;
}

/**
 * Represents metadata extracted from a Docker image
 */
export interface ImageMetadata {
  labels: Record<string, string>;
  created: string;
  size: number;
}

/**
 * List all Docker images with names containing "mat-engines"
 * @returns Array of discovered Docker images with metadata
 */
export async function listMatEngineImages(): Promise<DockerImage[]> {
  try {
    const images = await docker.listImages();
    const matEngineImages: DockerImage[] = [];

    for (const image of images) {
      // Check if any of the image's RepoTags contain "mat-engines"
      if (!image.RepoTags || image.RepoTags.length === 0) {
        continue;
      }

      for (const repoTag of image.RepoTags) {
        if (repoTag.includes('mat-engines')) {
          // Parse name and tag from RepoTag (format: "name:tag")
          const [name, tag] = repoTag.split(':');

          // Get additional metadata (with error handling)
          const metadata = await getImageMetadata(repoTag);

          matEngineImages.push({
            name,
            tag: tag || 'latest',
            fullName: repoTag,
            id: image.Id,
            created: new Date(image.Created * 1000).toISOString(),
            size: image.Size,
            description:
              metadata.labels['description'] ||
              metadata.labels['org.opencontainers.image.description'],
            version:
              metadata.labels['version'] ||
              metadata.labels['org.opencontainers.image.version'] ||
              tag,
          });
        }
      }
    }

    return matEngineImages;
  } catch (error) {
    // Log detailed error information for debugging
    if (error instanceof Error) {
      console.error(
        '[DockerImageDiscovery] Failed to list images:',
        error.message,
      );
      console.error('[DockerImageDiscovery] Error stack:', error.stack);

      // Check for specific Docker daemon errors
      if (
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('connect ENOENT')
      ) {
        console.error(
          '[DockerImageDiscovery] Docker daemon appears to be unavailable. Please ensure Docker is running.',
        );
      }
    } else {
      console.error('[DockerImageDiscovery] Unknown error:', error);
    }

    // Return empty array to allow interface to function with only registered engines
    return [];
  }
}

/**
 * Get metadata from a Docker image (labels, creation date, etc.)
 * @param imageName - Full image name including tag
 * @returns Image metadata
 */
export async function getImageMetadata(
  imageName: string,
): Promise<ImageMetadata> {
  try {
    const image = docker.getImage(imageName);
    const imageInfo = await image.inspect();

    return {
      labels: imageInfo.Config?.Labels || {},
      created: imageInfo.Created,
      size: imageInfo.Size,
    };
  } catch (error) {
    // Log warning but don't fail the entire discovery process
    if (error instanceof Error) {
      console.warn(
        `[DockerImageDiscovery] Failed to get metadata for image ${imageName}:`,
        error.message,
      );
    } else {
      console.warn(
        `[DockerImageDiscovery] Failed to get metadata for image ${imageName}:`,
        error,
      );
    }

    // Return empty metadata on failure - image will still be displayed
    return {
      labels: {},
      created: new Date().toISOString(),
      size: 0,
    };
  }
}
