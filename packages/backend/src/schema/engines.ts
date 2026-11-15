/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { DimensionSchema } from './resource-registry.js';
import { DashboardSchema } from './metrics.js';

/**
 * Container status - tracks the Docker container lifecycle
 */
export const ContainerStatusEnum = z.enum([
  'pending',
  'pulling',
  'pulled',
  'deploying',
  'running',
  'pull_failed',
  'deploy_failed',
  'stopped',
]);

/**
 * Engine status - high-level status of the migration engine
 * - ready: Engine is running and tasks have been discovered
 * - updating: Engine is being registered, started, or reloaded
 * - stopped: Engine container is stopped
 * - error: Engine encountered an error during setup
 */
export const EngineStatusEnum = z.enum([
  'ready',
  'updating',
  'stopped',
  'error',
]);

export const PortStatusSchema = z.object({
  exposed: z.boolean(),
  hostPort: z.number().nullable(),
});

export const EnginePortStatusSchema = z.object({
  api: PortStatusSchema.nullable(),
  mcp: PortStatusSchema.nullable(),
});

export const MigrationEngineSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  version: z.string(),
  createdAt: z.iso.datetime(),
  dockerImageName: z.string(),
  /** High-level engine status */
  status: EngineStatusEnum,
  /** Container lifecycle status */
  containerStatus: ContainerStatusEnum,
  portStatus: EnginePortStatusSchema.optional(),
  /** Engine name from /.mat/metadata - persisted after discovery */
  engineMetadataName: z.string().optional(),
  /**
   * Reportable resource-registry dimensions declared by the engine at discovery.
   * Persisted so they survive a backend restart and remain available when
   * ingesting this engine's inventory.
   */
  dimensions: z.array(DimensionSchema).optional(),
  /** Default dashboard the engine ships for its resources; persisted at discovery. */
  defaultDashboard: DashboardSchema.optional(),
  /** Dashboard the engine ships for a single migration's resources; persisted at discovery. */
  migrationDashboard: DashboardSchema.optional(),
  /** Error message if status is 'error' */
  errorMessage: z.string().optional(),
  /** URL for accessing the engine API (Traefik or direct) */
  engineUrl: z.string().nullable().optional(),
  /** URL for accessing the engine MCP server (Traefik or direct) */
  mcpUrl: z.string().nullable().optional(),
});

export const MigrationEngineInputSchema = z.object({
  /** Docker image name (e.g., mat-core-engine) */
  dockerImageName: z.string(),
  /** Docker image version/tag (e.g., 1.0.0 or latest) */
  version: z.string(),
});

/**
 * The unified engine-configuration contract (platform side).
 *
 * These mirror the shapes an engine exposes over `GET/PUT /.mat/config`. They
 * are declared independently here — there is NO shared import across the
 * MAT-platform / engine workspace boundary; the contract is HTTP/runtime only.
 * The MAT backend proxies these calls and the frontend renders a settings form
 * per engine from the returned schema.
 */
export const EngineSettingTypeEnum = z.enum(['boolean', 'text', 'select']);

export const EngineSettingOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
});

/** A JSON-serialisable setting value (boolean toggle or string text/select). */
export const EngineSettingValueSchema = z.union([z.string(), z.boolean()]);

export const EngineSettingDefSchema = z.object({
  key: z.string(),
  type: EngineSettingTypeEnum,
  label: z.string(),
  description: z.string().optional(),
  default: EngineSettingValueSchema,
  options: z.array(EngineSettingOptionSchema).optional(),
});

/** `GET /.mat/config` response / `updateEngineConfig` result. */
export const EngineConfigSchema = z.object({
  settings: z.array(EngineSettingDefSchema),
  values: z.record(z.string(), EngineSettingValueSchema),
});

/**
 * Schema for a single selectable version of an engine image.
 */
export const EngineImageVersionSchema = z.object({
  tag: z.string(),
  version: z.string(),
  dockerImageName: z.string(), // name:tag for this exact version
  created: z.string(),
});

/**
 * Schema for an engine image collapsed across its tags.
 *
 * Each engine is pushed under both a semver tag and a `latest` alias pointing
 * at the same image, so discovery returns one entry per engine (defaulting to
 * `latest`) with the real semver in `version` and every selectable version in
 * `versions`.
 */
export const EngineImageSchema = z.object({
  // Image identification
  name: z.string(),
  dockerImageName: z.string(), // full name of the default selection (latest)
  tag: z.string(), // tag of the default selection (typically "latest")
  version: z.string(), // resolved semver behind the default selection

  // Metadata
  created: z.string(), // ISO datetime
  size: z.number(), // Size in bytes

  // Optional metadata from image labels
  description: z.string().optional(),

  // Every distinct selectable version, newest first
  versions: z.array(EngineImageVersionSchema),
});

/**
 * The minimum the UI shell needs to load an engine's pilet (design §9.1).
 *
 * Deliberately *not* `MigrationEngineSchema`: this is the shell's bootstrap, so it
 * carries only what a pilet loader uses — which engines are ready and where their
 * pilet lives — and none of the administrative payload (container status, ports,
 * image, config, dashboards) that `platform:engine.view` exists to protect.
 */
export const EnginePiletSchema = z.object({
  id: z.string(),
  /** The engine's self-declared name, falling back to the record's name. */
  name: z.string(),
  /** Base URL the pilet and its assets are served from. */
  engineUrl: z.string(),
  /**
   * Dashboard the engine ships for a single migration's resources.
   *
   * Here rather than only on the administrative read because a *member* of a
   * migration sees that dashboard on the migration's own page, and members hold no
   * global engine permission. It is engine-declared layout, in the same class as the
   * pilet itself — it names no migration and carries no data.
   */
  migrationDashboard: DashboardSchema.optional(),
});
export type EnginePilet = z.infer<typeof EnginePiletSchema>;
