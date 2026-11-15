/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  ResourceEventType,
  ResourceRow,
  ResourceStatus,
  TagMap,
} from '../../schema/resource-registry.js';

/**
 * Pure event-to-resource projection: given the current `resources` row (or null)
 * and a fully-materialised next state, compute the `changed` field list and the
 * next row, enforcing the ordering guard. Pure (not an SQL trigger) so it is
 * unit-testable.
 */

/** The complete current state of a resource, as carried in an event `payload`. */
export interface ResourceState {
  name: string;
  description: string | null;
  resource_type: string;
  status: ResourceStatus;
  wave_id: string | null;
  engine_tags: TagMap;
  user_tags: TagMap;
}

// Baseline for diffing a brand-new resource: fields that land on a real value
// differ from this and so appear in `changed`; fields left at default do not.
const EMPTY_STATE: ResourceState = {
  name: '',
  description: null,
  resource_type: '',
  status: '' as ResourceStatus,
  wave_id: null,
  engine_tags: {},
  user_tags: {},
};

const SCALAR_FIELDS = [
  'name',
  'description',
  'resource_type',
  'status',
  'wave_id',
] as const;

// Normalise `undefined` to `null` so the two compare equal.
function normaliseScalar(value: unknown): unknown {
  return value === undefined ? null : value;
}

function tagValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

// Emits `${prefix}.${key}` for every key added, removed, or changed.
function diffTagMap(
  prefix: 'engine_tags' | 'user_tags',
  prev: TagMap,
  next: TagMap,
): string[] {
  const changed: string[] = [];
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    if (!tagValueEqual(prev[key], next[key])) {
      changed.push(`${prefix}.${key}`);
    }
  }
  return changed;
}

// Scalar columns are listed by name; tag-map changes per key (e.g.
// `engine_tags.region`). `prev` is null for a new resource.
export function computeChanged(
  prev: ResourceState | null,
  next: ResourceState,
): string[] {
  const base = prev ?? EMPTY_STATE;
  const changed: string[] = [];

  for (const field of SCALAR_FIELDS) {
    if (normaliseScalar(base[field]) !== normaliseScalar(next[field])) {
      changed.push(field);
    }
  }

  changed.push(
    ...diffTagMap('engine_tags', base.engine_tags, next.engine_tags),
  );
  changed.push(...diffTagMap('user_tags', base.user_tags, next.user_tags));

  return changed;
}

export function stateFromRow(row: ResourceRow): ResourceState {
  return {
    name: row.name,
    description: row.description,
    resource_type: row.resource_type,
    status: row.status,
    wave_id: row.wave_id,
    engine_tags: row.engine_tags,
    user_tags: row.user_tags,
  };
}

// occurred_at is ISO-8601, so string comparison is chronological; seq breaks ties.
export function compareEventOrder(
  first: { occurred_at: string; seq: number },
  second: { occurred_at: string; seq: number },
): number {
  if (first.occurred_at < second.occurred_at) return -1;
  if (first.occurred_at > second.occurred_at) return 1;
  return first.seq - second.seq;
}

export interface ProjectionInput {
  type: ResourceEventType;
  seq: number;
  occurred_at: string;
  resource_id: string;
  engine_name: string;
  execution_id: string;
  state: ResourceState;
}

/**
 * Apply an event to the current projection row. A stale event (one ordered
 * before the row's last-applied `(occurred_at, seq)`) is skipped here but still
 * appends to the log; `apply: false` also covers deleting a non-existent
 * resource. `deleteResource` tombstones via `deleted_at`; create/update clear it.
 */
export function projectRow(
  current: ResourceRow | null,
  ev: ProjectionInput,
): { apply: boolean; row: ResourceRow | null } {
  if (
    current &&
    compareEventOrder(ev, {
      occurred_at: current.updated_at,
      seq: current.last_seq,
    }) < 0
  ) {
    return { apply: false, row: current };
  }

  if (ev.type === 'deleteResource' && !current) {
    return { apply: false, row: null };
  }

  const row: ResourceRow = {
    resource_id: ev.resource_id,
    engine_name: ev.engine_name,
    execution_id: ev.execution_id,
    name: ev.state.name,
    description: ev.state.description,
    resource_type: ev.state.resource_type,
    status: ev.state.status,
    wave_id: ev.state.wave_id,
    engine_tags: ev.state.engine_tags,
    user_tags: ev.state.user_tags,
    deleted_at: ev.type === 'deleteResource' ? ev.occurred_at : null,
    created_at: current?.created_at ?? ev.occurred_at,
    updated_at: ev.occurred_at,
    last_seq: ev.seq,
  };

  return { apply: true, row };
}
