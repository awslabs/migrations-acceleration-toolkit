/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Resolve the API URL for an engine by its metadata name.
 *
 * Checks engines list for a direct engineUrl or falls back to
 * constructing one from the host port status.
 *
 * Accepts either shape of record, because the two reads name that field differently
 * and both reach here: the public bootstrap read (`engines.listPilets`, via
 * `useReadyEnginesQuery` — what the migration and task pages use, since a member holds
 * no global engine permission) calls it `name`, while the administrative read
 * (`engines.listEngines`) calls it `engineMetadataName` and may carry only a host port.
 *
 * @param engineName - The engine metadata name to look up
 * @param engines - Engine records from either read
 * @returns The resolved engine URL, or undefined if not found/running
 */
export function resolveEngineUrl(
  engineName: string | undefined,
  engines: any[] | undefined,
): string | undefined {
  if (!engineName || !engines) return undefined;

  const engine = engines.find(
    (e: any) => (e.engineMetadataName ?? e.name) === engineName,
  );
  if (!engine) return undefined;

  if (engine.engineUrl) {
    return engine.engineUrl;
  }

  if (engine.portStatus?.api?.hostPort) {
    return `${window.location.protocol}//${window.location.hostname}:${engine.portStatus.api.hostPort}`;
  }

  return undefined;
}

/**
 * The engine URL a **pilet** should use for one task.
 *
 * Engine traffic from the browser is authorized by MAT at the gateway
 * (`middleware/engine-authz.ts`), and the gateway is told which task a request belongs to
 * by the token in the path — Traefik forwards the URI to the authorization endpoint but not
 * the request body, where a tRPC payload would carry it.
 *
 * So the platform hands each pilet a URL scoped to the task it is rendering. Pilets need no
 * change for this: they use the URL they are given, which is what keeps engines agnostic of
 * permissions (R1) while putting the platform back on the path (R11).
 *
 * Returns undefined when either part is missing — no token means the caller may not run the
 * task (the platform withholds it), and there is nothing to scope.
 */
export function taskScopedEngineUrl(
  engineUrl: string | undefined | null,
  taskToken: string | undefined,
): string | undefined {
  if (!engineUrl || !taskToken) return undefined;
  return `${engineUrl.replace(/\/+$/, '')}/mat-task/${taskToken}`;
}
