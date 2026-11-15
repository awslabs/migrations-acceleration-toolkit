/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { PLATFORM_DIMENSIONS } from '../../schema/metrics.js';

/**
 * Everything the metric compilers need to be entity-aware. The first segment of
 * a metric namespace (`resources/…`) selects one of these; a second entity such
 * as `migrations` is added by registering another config here, with no change to
 * the compilers themselves.
 */
export interface EntityConfig {
  table: string;
  eventTable: string;
  sentinel: string;
  scopeColumn: string;
  deletedColumn: string;
  identityColumns: string[];
  platformColumns: ReadonlySet<string>;
  eventPlatformColumns: ReadonlySet<string>;
  payloadPlatformFields: ReadonlySet<string>;
  ownershipColumns: Record<string, string>;
}

const RESOURCES: EntityConfig = {
  table: 'resources',
  eventTable: 'resource_events',
  sentinel: 'Resource',
  scopeColumn: 'execution_id',
  deletedColumn: 'deleted_at',
  identityColumns: ['resource_id', 'engine_name', 'execution_id'],
  platformColumns: new Set(PLATFORM_DIMENSIONS),
  eventPlatformColumns: new Set(['execution_id', 'engine_name']),
  payloadPlatformFields: new Set([
    'status',
    'resource_type',
    'wave_id',
    'name',
    'description',
  ]),
  ownershipColumns: { Engine: 'engine_tags', User: 'user_tags' },
};

const ENTITIES: Record<string, EntityConfig> = {
  Resources: RESOURCES,
};

export function entityConfig(entity: string): EntityConfig {
  const config = ENTITIES[entity];
  if (!config) throw new Error(`Unknown metric entity: ${entity}`);
  return config;
}
