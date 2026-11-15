/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The local-mode Traefik configuration.
 *
 * This is the dev server's entire routing table: a malformed entry does not degrade one
 * feature, it takes the whole app down (Traefik rejects the file and every route with it —
 * the reason the empty-`middlewares` guard below exists at all). The engine-gateway
 * authorization is wired here as well as in the deployed Docker labels, so these assertions
 * are what stop the two modes drifting apart.
 */

// Importing the backend's module graph fresh per case costs a few seconds on a cold run,
// well past vitest's 5s default.
vi.setConfig({ testTimeout: 30_000 });

const READY_ENGINE = {
  id: 'engine-1',
  name: 'mat-database',
  status: 'ready',
  engineUrl: '/registered-engines/mat-abc123',
  portStatus: { api: { hostPort: 31000 }, mcp: { hostPort: 31001 } },
};

vi.mock('./container-manager.js', () => ({
  getAllEnginesWithPortStatus: async () => [READY_ENGINE],
}));

async function load() {
  vi.resetModules();
  vi.stubEnv('MAT_PROXY_MODE', 'traefik-process');
  return import('./proxy-process.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

interface Http {
  routers: Record<
    string,
    { rule: string; middlewares?: string[]; priority?: number }
  >;
  middlewares: Record<string, Record<string, unknown>>;
  services: Record<string, unknown>;
}

const http = async (): Promise<Http> => {
  const { buildDynamicConfig } = await load();
  return (await buildDynamicConfig()).http as unknown as Http;
};

describe('local-mode dynamic config', () => {
  it('keeps the frontend, backend and kiro routes', async () => {
    const { routers } = await http();

    expect(Object.keys(routers)).toEqual(
      expect.arrayContaining(['frontend', 'backend', 'kiro']),
    );
  });

  it('authorizes every engine route through MAT', async () => {
    const { routers, middlewares } = await http();

    const engineRouters = Object.entries(routers).filter(([name]) =>
      name.startsWith('engine-'),
    );
    expect(engineRouters.length).toBeGreaterThan(0);

    for (const [name, router] of engineRouters) {
      // The MCP route is the agent's, authenticated by its service token at the backend;
      // the browser-facing API routes are the ones this gateway decides.
      if (name.endsWith('-mcp')) continue;
      const authz = (router.middlewares ?? []).find((m) =>
        m.startsWith('authz-'),
      );
      expect(authz, `${name} must be authorized`).toBeDefined();
      expect(middlewares[authz!]).toHaveProperty('forwardAuth');
    }
  });

  it('points forwardAuth at the backend on loopback, where Traefik can reach it', async () => {
    // The deployed mode cannot use loopback (Traefik is a separate container) and cannot use
    // the backend's container name either (the backend runs on the default bridge, so the
    // name does not resolve) — it uses the host gateway, as engine callbacks do. Getting
    // this wrong took every engine offline on the dev instance: Traefik answered 500 for
    // every engine request and readiness checks failed.
    // In this mode Traefik runs as a process beside the backend inside the dev container,
    // so a container name (what the deployed mode uses) would not resolve.
    const { middlewares } = await http();

    const [, authz] =
      Object.entries(middlewares).find(([name]) => name.startsWith('authz-')) ??
      [];
    expect(
      (authz as { forwardAuth: { address: string } }).forwardAuth.address,
    ).toBe('http://127.0.0.1:2022/internal/engine-authz');
  });

  it('routes task-scoped requests separately, above the plain engine route', async () => {
    const { routers } = await http();

    const task = Object.entries(routers).find(([name]) =>
      name.endsWith('-task'),
    )?.[1];
    const api = Object.entries(routers).find(([name]) =>
      name.endsWith('-api'),
    )?.[1];

    expect(task?.rule).toContain('/mat-task/');
    // Both rules match a task-scoped path, so the specific one has to win.
    expect(task?.priority ?? 0).toBeGreaterThan(api?.priority ?? 0);
  });

  it('strips the token and the engine prefix before the engine sees the path', async () => {
    // The engine is unchanged (R1): it must receive exactly the path it always received.
    const { middlewares } = await http();

    const [, rewrite] =
      Object.entries(middlewares).find(([name]) => name.startsWith('task-')) ??
      [];
    const { regex, replacement } = (
      rewrite as { replacePathRegex: { regex: string; replacement: string } }
    ).replacePathRegex;

    const rewritten =
      '/registered-engines/mat-abc123/mat-task/a-token/trpc/discovery.submit'.replace(
        new RegExp(regex),
        replacement,
      );
    expect(rewritten).toBe('/trpc/discovery.submit');
  });
});
