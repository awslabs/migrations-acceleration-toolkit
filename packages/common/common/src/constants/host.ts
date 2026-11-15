/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Whether the application is running in an AWS deployment (EC2/Docker).
 * Set via the AWS_DEPLOYMENT=1 environment variable in the Docker run command.
 */
export const IS_AWS_DEPLOYMENT = process.env.AWS_DEPLOYMENT === '1';

/**
 * How the authorization plugin behaves (design §10).
 *
 * - `off` — no checks at all. An escape hatch for an operator who has locked
 *   themselves out in a way the `mat-admins` group mapping cannot fix.
 * - `audit` — every decision is evaluated and a would-be denial is logged, but
 *   nothing is denied. This is how a deployment proves the policy table is
 *   complete before it starts refusing requests.
 * - `enforce` — decisions are enforced.
 *
 * **Ships as `enforce`.** It shipped as `audit` first (decision O6) because with 41
 * procedures previously unguarded, an audit log was the only credible way to show the
 * policy table was right before it started refusing requests. That soak has now run
 * on a real deployment: across the recorded window every would-be denial belonged to
 * a user who genuinely held no permission, none belonged to an administrator or a
 * migration owner, and once the console itself stopped offering what it could not use
 * (R12) the log went quiet. Enforcing is what the requirements ask for (R9); `audit`
 * remains available for a deployment that wants its own soak before switching on.
 *
 * An operator who has locked themselves out should reach for the `mat-admins` group
 * mapping first (R8) and `off` only if that cannot work — see the access-control
 * runbook in the docs.
 *
 * Irrelevant in local mode, where every check is bypassed anyway (R2).
 */
export type AuthzMode = 'off' | 'audit' | 'enforce';

export const MAT_AUTHZ_MODE: AuthzMode = ((): AuthzMode => {
  const explicit = process.env.MAT_AUTHZ_MODE;
  if (explicit === 'off' || explicit === 'audit' || explicit === 'enforce') {
    return explicit;
  }
  return 'enforce';
})();

/**
 * Whether engine containers should have the host's ~/.aws directory mounted
 * into them so they can use the developer's local AWS credentials.
 * Set via the MOUNT_AWS_CREDENTIALS=1 environment variable.
 * Enabled automatically in the backend serve target for local development.
 */
export const MOUNT_AWS_CREDENTIALS = process.env.MOUNT_AWS_CREDENTIALS === '1';

/**
 * The hostname used to reach sibling Docker containers from within a container.
 *
 * When the backend runs inside a Docker container (e.g. via docker-compose or
 * on EC2), it cannot reach engine containers at `localhost` because that refers
 * to the container's own loopback. Set `MAT_DOCKER_HOST` to the appropriate
 * hostname (typically `host.docker.internal`) so the backend can connect to
 * sibling containers via their host-mapped ports.
 *
 * Defaults to `localhost` for bare-metal / local development.
 */
export const DOCKER_HOST_ADDRESS: string =
  process.env.MAT_DOCKER_HOST || 'localhost';

/**
 * How the platform exposes engine containers to the browser and backend.
 *
 * - `traefik-host` — a Traefik reverse-proxy *container* runs on the host Docker
 *   daemon with fixed host ports (8888/8889) and the Docker provider routes to
 *   engine containers by label. This is the original behavior and the one used
 *   by AWS deployments (the ALB forwards `/registered-engines/*` to Traefik).
 * - `traefik-process` — a Traefik *process* runs inside the dev container as a
 *   single unified entrypoint fronting the frontend, backend, kiro-agent and
 *   engines. Engine containers publish random host ports (docker-outside-of-docker
 *   puts them on the host daemon) and Traefik reaches them via
 *   `host.docker.internal:<hostPort>` through a file-provider config. This lets
 *   multiple MAT instances run on one host, each behind its own random host port.
 * - `direct` — no proxy; engine containers publish random host ports and the
 *   browser/backend reach them directly.
 *
 * Controlled by the `MAT_PROXY_MODE` environment variable. For backward
 * compatibility, when `MAT_PROXY_MODE` is unset it is derived from the legacy
 * `USE_TRAEFIK=1` flag (`traefik-host` when set, otherwise `direct`).
 */
export type ProxyMode = 'traefik-host' | 'traefik-process' | 'direct';

export const MAT_PROXY_MODE: ProxyMode = ((): ProxyMode => {
  const explicit = process.env.MAT_PROXY_MODE;
  if (
    explicit === 'traefik-host' ||
    explicit === 'traefik-process' ||
    explicit === 'direct'
  ) {
    return explicit;
  }
  // Backward compatibility with the legacy USE_TRAEFIK flag.
  return process.env.USE_TRAEFIK === '1' ? 'traefik-host' : 'direct';
})();

/**
 * Whether the platform uses the host-container Traefik reverse proxy.
 *
 * Derived from {@link MAT_PROXY_MODE}. Kept as a boolean alias so existing
 * consumers (and the AWS infrastructure) behave exactly as before.
 */
export const USE_TRAEFIK: boolean = MAT_PROXY_MODE === 'traefik-host';

export const TRAEFIK_API_PORT = 8888;

export const TRAEFIK_MCP_PORT = 8889;

/**
 * Port the in-container Traefik process (`traefik-process` mode) listens on
 * inside the dev container. The dev container maps this to a *random* host port
 * so multiple instances can run simultaneously without colliding.
 */
export const IN_CONTAINER_PROXY_PORT = 9000;

/**
 * Optional per-instance identifier used to namespace engine container names (and
 * therefore their host data directories) on the shared host Docker daemon.
 *
 * When set (e.g. one value per dev container), two MAT instances can register
 * the *same* engine image without fighting over one host container. When unset,
 * container names keep their original `mat-<engineId>` form.
 */
export const MAT_INSTANCE_ID: string | undefined = process.env.MAT_INSTANCE_ID;

/**
 * Hostname of the Traefik reverse-proxy container on mat-network.
 *
 * When set (e.g. `mat-traefik`), kiro-agent uses Docker DNS to reach
 * Traefik directly on mat-network instead of routing through the host
 * network. This bypasses the ALB and its Cognito auth requirement.
 *
 * Undefined in local development — engine URLs fall back to
 * DOCKER_HOST_ADDRESS with host-mapped ports.
 */
export const TRAEFIK_HOST: string | undefined = process.env.MAT_TRAEFIK_HOST;

/**
 * Public base URL for browser-facing engine URLs.
 *
 * When set (e.g. `https://mat.example.com`), engine URLs returned in API
 * responses use this origin instead of the Docker-internal address. This
 * ensures the browser can reach engines through the ALB without any
 * client-side URL rewriting.
 *
 * Leave unset for local development — engine URLs will use DOCKER_HOST_ADDRESS
 * with direct ports or localhost Traefik as appropriate.
 */
export const PUBLIC_BASE_URL: string | undefined = process.env.PUBLIC_BASE_URL;
