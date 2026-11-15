/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  type SchemaFailureReason,
  SchemaFailureReasonSchema,
  type VersionedDatabaseStatus,
  VersionedDatabaseStatusSchema,
} from './sqlite.js';

// Engines map their own internal status to one of these before emitting, so the
// platform stays engine-agnostic.
export const ResourceStatusSchema = z.enum([
  'discovered',
  'assessed',
  'planned',
  'in_progress',
  'completed',
  'failed',
  'skipped',
  'cancelled',
]);
export type ResourceStatus = z.infer<typeof ResourceStatusSchema>;

export const EventSourceSchema = z.enum(['engine', 'platform', 'user']);
export type EventSource = z.infer<typeof EventSourceSchema>;

export const ResourceEventTypeSchema = z.enum([
  'createResource',
  'updateResource',
  'deleteResource',
]);
export type ResourceEventType = z.infer<typeof ResourceEventTypeSchema>;

// Carried on every event row.
export const EventContextSchema = z.object({
  source: EventSourceSchema,
  engine_name: z.string(),
  execution_id: z.string(),
  // ISO-8601; the write library stamps now() when omitted. Orders the timeline
  // (seq breaks ties) and buckets time-series.
  occurred_at: z.string().optional(),
});
export type EventContext = z.infer<typeof EventContextSchema>;

// Each engine's item is its own shape but MUST include these four columns; extra
// fields are projected into `engine_tags` via declared dimensions.
export const InventoryItemSchema = z
  .object({
    // Unique within the batch; the registry's identity for the resource.
    resource_id: z.string(),
    resource_type: z.string(),
    name: z.string(),
    status: ResourceStatusSchema,
    description: z.string().optional(),
  })
  .catchall(z.unknown());
export type InventoryItem = z.infer<typeof InventoryItemSchema>;

export const DimensionSchema = z.object({
  // `$.`-dotted JSON path into the inventory item (e.g. `$.performance.cpu.p99`),
  // resolved at intake into `engine_tags` under the flattened name.
  key: z.string(),
  // Whether the value can be aggregated (Sum/Average/…) or only grouped/counted.
  // Absent on records predating the field; treated as non-numeric.
  type: z.enum(['number', 'string']).optional(),
  // Display hint for axis formatting (e.g. `GB`, `%`); only meaningful for numbers.
  unit: z.string().optional(),
});
export type Dimension = z.infer<typeof DimensionSchema>;

export const EngineDiscoverySchema = z.object({
  engineName: z.string(),
  dimensions: z.array(DimensionSchema).default([]),
});
export type EngineDiscovery = z.infer<typeof EngineDiscoverySchema>;

export const TagMapSchema = z.record(z.string(), z.unknown());
export type TagMap = z.infer<typeof TagMapSchema>;

// Full resource state captured in an event's `payload`.
export const ResourcePayloadSchema = z.object({
  name: z.string(),
  description: z.string().nullable().optional(),
  resource_type: z.string(),
  status: ResourceStatusSchema,
  wave_id: z.string().nullable().optional(),
  engine_tags: TagMapSchema.optional(),
  user_tags: TagMapSchema.optional(),
});
export type ResourcePayload = z.infer<typeof ResourcePayloadSchema>;

export interface ResourceEventRow {
  seq: number;
  type: ResourceEventType;
  source: EventSource;
  resource_id: string;
  engine_name: string;
  execution_id: string;
  occurred_at: string;
  payload: ResourcePayload;
  // Field names that changed; tag-map changes recorded per key (e.g.
  // `engine_tags.storageAllocatedGb`). Empty for deleteResource.
  changed: string[];
}

// Doubles as the read API shape for a current-state `resources` row.
export const ResourceRowSchema = z.object({
  resource_id: z.string(),
  execution_id: z.string(),
  engine_name: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  resource_type: z.string(),
  status: ResourceStatusSchema,
  wave_id: z.string().nullable(),
  engine_tags: TagMapSchema,
  user_tags: TagMapSchema,
  deleted_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  last_seq: z.number(),
});
export type ResourceRow = z.infer<typeof ResourceRowSchema>;

export const ProcessInventoryInputSchema = z.object({
  context: EventContextSchema,
  inventory: z.array(InventoryItemSchema),
  // When true, the batch is the authoritative full set for its
  // (execution_id, engine_name): live resources absent from it are tombstoned.
  // Incremental/partial pushes must set this false.
  replace: z.boolean().optional(),
});
export type ProcessInventoryInput = z.infer<typeof ProcessInventoryInputSchema>;

// AWS tagging model: upserts the keys it carries, never replaces the map, so a
// key the caller never saw is never destroyed.
export const TagResourceInputSchema = z.object({
  context: EventContextSchema,
  resource_id: z.string(),
  tags: TagMapSchema,
});
export type TagResourceInput = z.infer<typeof TagResourceInputSchema>;

export const UntagResourceInputSchema = z.object({
  context: EventContextSchema,
  resource_id: z.string(),
  tag_keys: z.array(z.string()).min(1),
});
export type UntagResourceInput = z.infer<typeof UntagResourceInputSchema>;

// The UI-facing forms of the above: they identify the resource by its three
// identity columns and let the procedure author the `EventContext`, so a client
// can't claim an event came from an engine.
export const TagResourceRequestSchema = z.object({
  executionId: z.string(),
  engineName: z.string(),
  resourceId: z.string(),
  tags: TagMapSchema,
});
export type TagResourceRequest = z.infer<typeof TagResourceRequestSchema>;

export const UntagResourceRequestSchema = z.object({
  executionId: z.string(),
  engineName: z.string(),
  resourceId: z.string(),
  tagKeys: z.array(z.string()).min(1),
});
export type UntagResourceRequest = z.infer<typeof UntagResourceRequestSchema>;

export const TagResourceOutputSchema = z.object({
  // False when the write was a no-op: either the tags already matched, or the
  // resource is gone. The registry does not distinguish the two, so this is not
  // treated as an error — callers refetch and see the current state either way.
  updated: z.boolean(),
});
export type TagResourceOutput = z.infer<typeof TagResourceOutputSchema>;

export const SetWaveStatusInputSchema = z.object({
  context: EventContextSchema,
  resource_ids: z.array(z.string()),
  status: ResourceStatusSchema,
  wave_id: z.string().optional(),
});
export type SetWaveStatusInput = z.infer<typeof SetWaveStatusInputSchema>;

export const ListResourcesInputSchema = z.object({
  executionId: z.string().optional(),
  engineName: z.string().optional(),
  status: ResourceStatusSchema.optional(),
  includeDeleted: z.boolean().optional(),
});
export type ListResourcesInput = z.infer<typeof ListResourcesInputSchema>;

export const ListResourcesOutputSchema = z.object({
  resources: z.array(ResourceRowSchema),
  total: z.number(),
});

// The registry's names for the shared versioned-database vocabulary
// (`schema/sqlite.ts`), kept as aliases so existing call sites and the
// `getRegistryStatus` output schema are unchanged.
export const RegistryFailureReasonSchema = SchemaFailureReasonSchema;
export type RegistryFailureReason = SchemaFailureReason;

// Reported rather than thrown, so the UI can explain why resource data is
// missing and name the file to remove. `version` is the schema version on disk,
// null when it could not be read.
export const RegistryStatusSchema = VersionedDatabaseStatusSchema;
export type RegistryStatus = VersionedDatabaseStatus;
