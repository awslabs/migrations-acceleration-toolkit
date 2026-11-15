/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as ecr from '@aws-sdk/client-ecr';

const ecrClient = new ecr.ECRClient({ region: process.env.AWS_REGION });

/** Matches an ECR registry host, capturing nothing — used to skip non-ECR images. */
const ECR_REGISTRY_PATTERN =
  /^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com$/;

export interface DockerAuthConfig {
  username: string;
  password: string;
  serveraddress: string;
}

/**
 * Registry host of an image reference, or undefined when the reference has no
 * registry (e.g. `mat-engines-core:latest`, which is local or Docker Hub).
 */
function registryOf(imageName: string): string | undefined {
  const [maybeRegistry] = imageName.split('/');
  return maybeRegistry?.includes('.') ? maybeRegistry : undefined;
}

// Tokens last 12 hours; cache per registry and refresh shortly before expiry so
// a long-lived instance keeps pulling without a restart.
const tokenCache = new Map<
  string,
  { auth: DockerAuthConfig; expires: number }
>();
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/**
 * Docker auth for an ECR-hosted image, or undefined for any other registry.
 *
 * Without this dockerode sends no credentials and ECR rejects the pull with
 * "no basic auth credentials".
 */
export async function getEcrAuthConfig(
  imageName: string,
): Promise<DockerAuthConfig | undefined> {
  const registry = registryOf(imageName);
  if (!registry || !ECR_REGISTRY_PATTERN.test(registry)) {
    return undefined;
  }

  const cached = tokenCache.get(registry);
  if (cached && cached.expires - EXPIRY_MARGIN_MS > Date.now()) {
    return cached.auth;
  }

  const { authorizationData = [] } = await ecrClient.send(
    new ecr.GetAuthorizationTokenCommand({}),
  );
  const [data] = authorizationData;
  if (!data?.authorizationToken) {
    throw new Error(`Failed to obtain an ECR token for ${registry}`);
  }

  // authorizationToken is base64("AWS:<password>").
  const decoded = Buffer.from(data.authorizationToken, 'base64').toString(
    'utf-8',
  );
  const separator = decoded.indexOf(':');
  if (separator < 0) {
    throw new Error(`Malformed ECR authorization token for ${registry}`);
  }

  const auth: DockerAuthConfig = {
    username: decoded.slice(0, separator),
    password: decoded.slice(separator + 1),
    serveraddress: `https://${registry}`,
  };

  tokenCache.set(registry, {
    auth,
    expires: data.expiresAt?.getTime() ?? Date.now() + EXPIRY_MARGIN_MS,
  });

  return auth;
}

/** Exposed for tests; clears cached registry tokens. */
export function clearEcrAuthCache(): void {
  tokenCache.clear();
}
