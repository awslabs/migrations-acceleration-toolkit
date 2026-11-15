/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export function isLocalDevelopment(): boolean {
  return (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );
}

/**
 * Whether the app is served behind a single unified reverse proxy
 * (`traefik-process` mode). When true, the browser reaches the backend and
 * kiro-agent same-origin (through the proxy on the random host port) rather than
 * via hardcoded local-dev ports. Injected at build time via the `VITE_`-prefixed
 * env var so Vite exposes it to client code.
 */
const UNIFIED_PROXY = import.meta.env.VITE_UNIFIED_PROXY === '1';

/**
 * Get the HTTP API URL for a service.
 * @param port - The port the service listens on (used in local development)
 * @param basePath - The ALB path prefix for this service in production (default: '/api')
 */
export function getHttpApiUrl(port: number, basePath = '/api'): string {
  if (isLocalDevelopment() && !UNIFIED_PROXY) {
    return `${window.location.protocol}//${window.location.hostname}:${port}${basePath}`;
  }

  // Same-origin: the unified proxy (traefik-process) or the production ALB
  // forwards by path prefix. Use `host` (not `hostname`) so the proxy's port is
  // preserved — the dev-container proxy listens on a random host port; default
  // ports (80/443) are omitted by `host`, so this stays correct in production.
  return `${window.location.protocol}//${window.location.host}${basePath}`;
}

/**
 * Get the WebSocket API URL for a service.
 * @param port - The port the service listens on (used in local development)
 * @param wsPath - The WebSocket path (default: '/wss')
 */
export function getWebSocketApiUrl(port: number, wsPath = '/wss'): string {
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

  if (isLocalDevelopment() && !UNIFIED_PROXY) {
    return `${wsProtocol}//${window.location.hostname}:${port}${wsPath}`;
  }

  // Same-origin: use `host` (not `hostname`) so the unified proxy's port is
  // preserved; default ports are omitted, so production (ALB) is unaffected.
  return `${wsProtocol}//${window.location.host}${wsPath}`;
}
