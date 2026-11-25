/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type Database from 'better-sqlite3';
import {
  holdsWriteLease,
  whenWriteLeaseAcquired,
} from '../sqlite/write-lease.js';
import type {
  Dimension,
  EventContext,
  ProcessInventoryInput,
  ResourceEventRow,
  ResourceEventType,
  ResourceRow,
  SetWaveStatusInput,
  TagMap,
  TagResourceInput,
  UntagResourceInput,
} from '../../schema/resource-registry.js';
import {
  PLATFORM_DIMENSIONS,
  type Metric,
  type MetricDimension,
  type MetricSeries,
  type Widget,
} from '../../schema/metrics.js';
import { getRegistryDatabase, RegistryUnavailableError } from './db.js';
import {
  createDimensionIndex,
  extractEngineTags,
  flattenDimensionKey,
  ingestEngineDimensions,
} from './dimensions.js';
import {
  compileMetric,
  dimensionKeysByOwnership,
  resolveDimension,
} from './metric-sql.js';
import { executionScopeClause } from './dimension-sql.js';
import { resolveTimeRange } from './time-range.js';
import {
  computeChanged,
  projectRow,
  stateFromRow,
  type ProjectionInput,
  type ResourceState,
} from './projection.js';

// Placeholder label for a grouped series/slice whose GroupBy dimension is null —
// e.g. resources that carry no value for that dimension.
const NO_VALUE_LABEL = '(no value)';

/**
 * The single write funnel for the registry: callers pass intent (an inventory
 * batch, a tag set, a wave change) and the store diffs against current state,
 * appends to `resource_events`, and updates `resources` in one transaction.
 *
 * better-sqlite3 is synchronous and transactions serialise, so concurrent
 * writers to the same resource apply one-at-a-time and the `(occurred_at, seq)`
 * staleness guard in the projection stays correct.
 */
/**
 * Bounds the deferred index-retry chain. `whenWriteLeaseAcquired` is
 * synchronous when the lease is held, so re-queueing on failure must stop.
 */
const MAX_INDEX_RETRIES = 3;

/**
 * Gap between failed index-retry attempts. Long enough that a lock held by the
 * outgoing instance has cleared, short enough that the indexes exist well
 * before anybody queries them.
 */
const INDEX_RETRY_DELAY_MS = 10_000;

/**
 * Whether a failure means only "this instance is not the writer yet".
 *
 * Those are re-deferred rather than counted against the retry cap: the cap is
 * there to stop retrying work that cannot succeed, and waiting for the lease is
 * exactly what the retry is for.
 */
function isDeferrable(err: unknown): boolean {
  if (err instanceof RegistryUnavailableError) return true;
  if (err === null || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('SQLITE_READONLY');
}

export class ResourceRegistryStore {
  /** Only set when a caller injects one (tests). Production resolves per access. */
  private readonly injectedDb: Database.Database | undefined;
  private readonly dimensionsByEngine = new Map<string, Dimension[]>();
  /** Engines with an index-creation retry already queued for the next lease. */
  private readonly pendingIndexRetries = new Set<string>();
  /** Consecutive failed index retries per engine; see the cap in the catch. */
  private readonly indexRetryAttempts = new Map<string, number>();
  /** Pending retry timers; see {@link stopIndexRetries}. */
  private readonly indexRetryTimers = new Set<NodeJS.Timeout>();
  /** Engines whose retry was cancelled by a stop; see {@link resumeIndexRetries}. */
  private readonly strandedIndexEngines = new Set<string>();
  /**
   * Bumped by {@link stopIndexRetries}. A queued lease callback captures the
   * value it was created with and does nothing if it no longer matches.
   *
   * Needed because a callback already sitting in `whenWriteLeaseAcquired`'s
   * queue cannot be cancelled. Without this it still ran after the lease was
   * lost — failing with a read-only error — and worse, on the way out it
   * deleted the pending and attempt state belonging to a *newer* chain started
   * after the stop, which let a third chain start and unbounded the budget
   * again.
   */
  private indexRetryGeneration = 0;

  constructor(db?: Database.Database) {
    this.injectedDb = db;
  }

  // Resolved on use, not in the constructor: the store is constructed at module
  // load, so resolving here would make an unmigratable registry stop the backend
  // booting. Throws RegistryUnavailableError instead, at the point of use.
  //
  // Resolved on *every* use rather than memoised, which matters on shared
  // storage: a store that first resolved while this instance was waiting for the
  // write lease would capture a read-only connection and keep it for the life of
  // the process, so every write would fail with `SQLITE_READONLY` long after the
  // lease was acquired. That is not hypothetical — it happened on a deployed
  // instance, where 36 inventory ingests failed this way after a deploy while
  // the health check reported the instance as the writer. `getRegistryDatabase()`
  // is a singleton lookup plus a writability comparison, so per-access is cheap.
  private get db(): Database.Database {
    return this.injectedDb ?? getRegistryDatabase();
  }

  registerEngineDimensions(engineName: string, dimensions: Dimension[]): void {
    this.dimensionsByEngine.set(engineName, dimensions);
    // The declaration is already recorded, on the line above and in memory, so
    // nothing below can lose it — that ordering is load-bearing, because the
    // declaration is what `listDimensions` and the deferred retry both read.
    //
    // What the catch covers is the whole `ingestEngineDimensions` call, not
    // only the index creation within it: a read-only, contended or unavailable
    // registry must not fail engine discovery or the startup rehydrate, and
    // everything that call does to the *database* is a query optimisation.
    // Anything other than those reasons is a real bug and is rethrown.
    try {
      // Read once per operation, not per statement: the accessor can hand back
      // a different connection after a lease change, and an operation that read
      // it twice could straddle a closed handle. *Inside* the try, because the
      // accessor itself is what throws RegistryUnavailableError — reading it
      // outside put that throw beyond the handler that exists to tolerate it,
      // which would have failed engine discovery and the startup rehydrate.
      const db = this.db;
      ingestEngineDimensions(db, dimensions);
    } catch (err) {
      // Read-only counts the same as unavailable here: on shared storage an
      // instance without the write lease cannot create indexes, and the
      // declaration above — the part that matters for serving reads — is
      // already recorded. Failing would take the startup rehydrate with it.
      //
      // Matched on the SQLite error *code*, not the message text, so an
      // unrelated error that happens to mention "readonly" is still a failure.
      // Guarded: a thrown `null` or `undefined` would make the property read
      // itself throw, replacing the original error and escaping this handler.
      const code =
        err !== null && typeof err === 'object'
          ? (err as { code?: unknown }).code
          : undefined;
      const readOnly =
        typeof code === 'string' && code.startsWith('SQLITE_READONLY');
      // Contention is deferrable too, and it is the case `queueIndexRetry`'s
      // own documentation names as the reason the retry exists: a lock held by
      // the outgoing instance during a deploy overlap. Rethrowing it here
      // failed engine discovery or the boot rehydrate outright and queued no
      // retry, so the first attempt was not covered by the retry logic at all.
      const contended =
        typeof code === 'string' &&
        (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
      if (!(err instanceof RegistryUnavailableError) && !readOnly && !contended)
        throw err;
      console.warn(
        `[Registry] Deferred dimension indexes for ${engineName}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // Retried when this instance next becomes the writer. Without this the
      // indexes stayed missing until the next restart — nothing else creates
      // them — and a partial set from a mid-way failure stayed partial. One
      // pending retry per engine, reading the *current* declaration when it
      // fires: re-registering an engine (rehydrate, re-discovery) used to queue
      // another callback holding its own captured array, so stale ones would
      // run too and build indexes for dimensions since replaced.
      this.queueIndexRetry(engineName);
    }
  }

  /**
   * Schedule one attempt to build an engine's dimension indexes as soon as this
   * process is the writer.
   *
   * Registered rather than retried in place because `whenWriteLeaseAcquired`
   * callbacks are one-shot — spliced off before they run — so a failed attempt
   * has to register a new one. Bounded, because that helper runs its callback
   * *synchronously* when the lease is already held: an unbounded re-queue
   * recursed until the stack overflowed, crashing the process over a missing
   * index.
   *
   * The re-queue goes through here and not through `registerEngineDimensions`,
   * which only schedules a retry for `RegistryUnavailable` and read-only
   * errors: a retry that failed with `SQLITE_BUSY` or `SQLITE_FULL` was
   * rethrown and nothing was queued, so the log line promising a retry was
   * wrong and the indexes stayed missing until a restart.
   */
  private queueIndexRetry(engineName: string): void {
    if (this.pendingIndexRetries.has(engineName)) return;
    // Held for the *whole* chain — callback, backoff timer, next callback — and
    // cleared only when the chain ends. Clearing it when the callback started
    // left a window in which a backoff timer was outstanding but the engine
    // looked un-queued, so `registerEngineDimensions` could start a second
    // chain: two chains then shared `indexRetryAttempts`, overwrote each
    // other's counts and left extra timers running, so the retry budget was
    // not bounded at all.
    this.pendingIndexRetries.add(engineName);
    const generation = this.indexRetryGeneration;
    whenWriteLeaseAcquired(() => {
      // Superseded by a stop: this callback belongs to a cancelled chain, so it
      // must touch nothing — not the database (the lease may be gone) and not
      // the bookkeeping (it may now describe a newer chain).
      if (generation !== this.indexRetryGeneration) return;
      const current = this.dimensionsByEngine.get(engineName);
      if (!current) {
        this.pendingIndexRetries.delete(engineName);
        this.indexRetryAttempts.delete(engineName);
        return;
      }
      try {
        ingestEngineDimensions(this.db, current);
        // All cleared on success, so a later failure cycle for this engine
        // starts from a full attempt budget rather than inheriting a stale
        // count and giving up early.
        this.pendingIndexRetries.delete(engineName);
        this.indexRetryAttempts.delete(engineName);
        console.log(
          `[Registry] Created deferred dimension indexes for ${engineName}`,
        );
      } catch (retryErr) {
        // A failure that only means "not the writer right now" does not count
        // against the budget. The cap exists to stop retrying something that
        // cannot work — a bad DDL, a full disk — and a read-only or unavailable
        // store is the opposite: it is precisely what the retry is waiting for.
        // Counting those spent the whole budget in the gap between the lease
        // moving and `stopIndexRetries` running, after which nothing re-queued
        // the engine until it was registered again.
        // `&& !holdsWriteLease()` matters: the re-queue runs the callback
        // *synchronously* when the lease is held, so re-deferring in that state
        // would recurse until the stack overflowed. The exemption is for "not
        // the writer yet", and not holding the lease is what that means — a
        // deferrable-looking error while this instance *is* the writer is a
        // real failure and spends an attempt like any other.
        if (isDeferrable(retryErr) && !holdsWriteLease()) {
          console.warn(
            `[Registry] Dimension indexes for ${engineName} still need the ` +
              `write lease; re-deferring without spending a retry: ` +
              `${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
          );
          this.pendingIndexRetries.delete(engineName);
          this.queueIndexRetry(engineName);
          return;
        }
        const attempts = (this.indexRetryAttempts.get(engineName) ?? 0) + 1;
        if (attempts >= MAX_INDEX_RETRIES) {
          this.pendingIndexRetries.delete(engineName);
          this.indexRetryAttempts.delete(engineName);
          console.error(
            `[Registry] Giving up on dimension indexes for ${engineName} ` +
              `after ${attempts} attempts; they will be retried when the ` +
              `engine is next registered:`,
            retryErr,
          );
          return;
        }
        this.indexRetryAttempts.set(engineName, attempts);
        console.error(
          `[Registry] Could not create dimension indexes for ${engineName} ` +
            `(attempt ${attempts} of ${MAX_INDEX_RETRIES}); retrying in ` +
            `${INDEX_RETRY_DELAY_MS}ms:`,
          retryErr,
        );
        // Deferred, not re-queued inline. `whenWriteLeaseAcquired` is
        // synchronous when the lease is already held, so re-queueing from here
        // ran every remaining attempt back-to-back inside this catch block:
        // the whole budget was spent in one burst during boot rehydrate, which
        // is blocking work and log noise at the worst moment, and nothing was
        // left for the condition to clear. A timer gives a transient cause
        // (`SQLITE_BUSY`, a lock held by the outgoing instance) time to pass.
        const timer = setTimeout(() => {
          this.indexRetryTimers.delete(timer);
          // Released immediately before re-queuing, so the chain continues as
          // one chain rather than being rejected as a duplicate of itself.
          this.pendingIndexRetries.delete(engineName);
          this.queueIndexRetry(engineName);
        }, INDEX_RETRY_DELAY_MS);
        timer.unref?.();
        this.indexRetryTimers.add(timer);
      }
    });
  }

  /**
   * Cancel any pending index retry.
   *
   * Called when this process stops being the writer, because a retry that fires
   * afterwards would try to write without the lease — logging a read-only
   * failure and burning an attempt for nothing.
   */
  stopIndexRetries(): void {
    for (const timer of this.indexRetryTimers) clearTimeout(timer);
    this.indexRetryTimers.clear();
    // Recorded, not re-queued here. `stopIndexRetries` is called from
    // `stopLeaseBoundWork`, which runs *before* the lease is released — so the
    // lease is still held, and `whenWriteLeaseAcquired` would run the callback
    // synchronously, scheduling fresh timers moments after they were cleared.
    // That defeats the whole point of being asked to stop.
    //
    // Keyed off `pendingIndexRetries`, not the attempt counts: an engine whose
    // *first* deferred attempt is still queued has no attempt count yet, so
    // counting from there silently dropped exactly the engines that had never
    // managed a single try.
    for (const engineName of this.pendingIndexRetries) {
      if (this.dimensionsByEngine.has(engineName)) {
        this.strandedIndexEngines.add(engineName);
      }
    }
    // Invalidates every callback already sitting in the lease queue; see the
    // field's comment. Must happen before the sets are cleared, so a stale
    // callback cannot observe the cleared state as its own.
    this.indexRetryGeneration += 1;
    // The attempt counts go with it: resuming is a *new* situation (a
    // reacquired lease), and inheriting a count from the previous one made it
    // give up before its budget.
    this.indexRetryAttempts.clear();
    this.pendingIndexRetries.clear();
  }

  /**
   * Re-queue the retries {@link stopIndexRetries} put aside.
   *
   * Called when this process becomes the writer again, which is the only point
   * at which the work can actually be done — and the only point at which
   * re-queuing cannot immediately undo a stop.
   */
  resumeIndexRetries(): void {
    const stranded = [...this.strandedIndexEngines];
    this.strandedIndexEngines.clear();
    for (const engineName of stranded) {
      if (this.dimensionsByEngine.has(engineName)) {
        this.queueIndexRetry(engineName);
      }
    }
  }

  listDimensions(): MetricDimension[] {
    const platform: MetricDimension[] = PLATFORM_DIMENSIONS.map((key) => ({
      namespace: 'Resources/Platform' as const,
      key,
    }));
    const engine: MetricDimension[] = [];
    const seen = new Set<string>();
    for (const dimensions of this.dimensionsByEngine.values()) {
      for (const { key, type, unit } of dimensions) {
        const flat = flattenDimensionKey(key);
        if (seen.has(flat)) continue;
        seen.add(flat);
        engine.push({
          namespace: 'Resources/Engine',
          key: flat,
          unit,
          numeric: type === 'number',
        });
      }
    }
    return [...platform, ...engine, ...this.discoverUserDimensions()];
  }

  // User tags have no declared schema, so their keys are discovered from the
  // values present across current resources. Treated as categorical (no type).
  private discoverUserDimensions(): MetricDimension[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT je.key AS key
         FROM resources, json_each(resources.user_tags) je
         WHERE resources.deleted_at IS NULL
         ORDER BY je.key`,
      )
      .all() as { key: string }[];
    return rows.map((r) => ({ namespace: 'Resources/User', key: r.key }));
  }

  // Index-on-read for user tags: they have no declared schema (unlike engine
  // dimensions indexed at discovery), so create the expression index for a
  // metric's User keys the first time they are queried. Idempotent.
  private ensureUserTagIndexes(metric: Metric): void {
    for (const key of dimensionKeysByOwnership(metric).User ?? []) {
      createDimensionIndex(this.db, 'user_tags', key);
    }
  }

  // Distinct non-null values of a dimension across current (non-deleted)
  // resources, to suggest in filter inputs. `limit` caps suggestions only — the
  // UI still accepts free-typed values — and `truncated` flags that more exist.
  // `rawKey` is resolved through the shared allowlist.
  listDimensionValues(
    rawKey: string,
    limit = 100,
    /** Executions the caller may see (R10, §7.2); undefined is unrestricted. */
    visibleExecutionIds?: readonly string[],
  ): { values: string[]; truncated: boolean } {
    // A user tag only arrives here explicitly prefixed (default namespace is
    // Resources/Platform); index it on read like the query path does.
    const userPrefix = 'Resources/User:';
    if (rawKey.startsWith(userPrefix)) {
      createDimensionIndex(
        this.db,
        'user_tags',
        rawKey.slice(userPrefix.length),
      );
    }
    const { expr, params } = resolveDimension(rawKey, 'Resources/Platform');
    // The value list is a distinct-over-rows read, so it needs the same scope as
    // the aggregates: otherwise a filter dropdown enumerates values that only
    // exist in migrations the caller cannot see.
    const visibility = executionScopeClause(
      'execution_id',
      visibleExecutionIds,
    );
    const rows = this.db
      .prepare(
        `SELECT DISTINCT ${expr} AS value FROM resources
         WHERE deleted_at IS NULL AND ${expr} IS NOT NULL
         ${visibility ? `AND ${visibility.clause}` : ''}
         ORDER BY value LIMIT ?`,
      )
      .all(...params, ...params, ...(visibility?.params ?? []), limit + 1) as {
      value: unknown;
    }[];
    const values = rows.map((r) => String(r.value));
    return { values: values.slice(0, limit), truncated: values.length > limit };
  }

  processInventory(input: ProcessInventoryInput): number {
    const { context, inventory, replace } = input;
    const occurredAt = context.occurred_at ?? new Date().toISOString();
    const dimensions = this.dimensionsByEngine.get(context.engine_name) ?? [];

    const run = this.db.transaction(() => {
      let applied = 0;
      for (const item of inventory) {
        const current = this.getRow(
          context.execution_id,
          context.engine_name,
          item.resource_id,
        );
        const next: ResourceState = {
          name: item.name,
          description: item.description ?? null,
          resource_type: item.resource_type,
          status: item.status,
          // Inventory owns neither wave assignment nor user tags; preserve both.
          wave_id: current?.wave_id ?? null,
          engine_tags: extractEngineTags(item, dimensions),
          user_tags: current?.user_tags ?? {},
        };

        const type: ResourceEventType = current
          ? 'updateResource'
          : 'createResource';
        if (
          this.emitWithin(
            context,
            occurredAt,
            item.resource_id,
            type,
            next,
            current,
          )
        ) {
          applied++;
        }
      }

      // An authoritative batch is the full set for its (execution_id,
      // engine_name); reconcile by tombstoning live resources it omits, so a
      // resubmission that drops a resource removes it. Absent on incremental
      // pushes (the default), which only upsert what they carry.
      if (replace) {
        const present = new Set(inventory.map((item) => item.resource_id));
        for (const row of this.listResources({
          executionId: context.execution_id,
          engineName: context.engine_name,
        })) {
          if (!present.has(row.resource_id)) {
            if (
              this.emitWithin(
                context,
                occurredAt,
                row.resource_id,
                'deleteResource',
                stateFromRow(row),
                row,
                /* forceChangedEmpty */ true,
              )
            ) {
              applied++;
            }
          }
        }
      }

      return applied;
    });

    return run();
  }

  tagResource(input: TagResourceInput): boolean {
    return this.mergeUserTags(input.context, input.resource_id, (tags) => ({
      ...tags,
      ...input.tags,
    }));
  }

  untagResource(input: UntagResourceInput): boolean {
    return this.mergeUserTags(input.context, input.resource_id, (tags) => {
      const next = { ...tags };
      for (const key of input.tag_keys) delete next[key];
      return next;
    });
  }

  // The merge runs inside the transaction that reads the row, so two concurrent
  // edits each apply to the other's committed result rather than to the same
  // stale map. Callers therefore never need to send tags they did not touch.
  private mergeUserTags(
    context: EventContext,
    resourceId: string,
    merge: (tags: TagMap) => TagMap,
  ): boolean {
    const occurredAt = context.occurred_at ?? new Date().toISOString();

    const run = this.db.transaction(() => {
      const current = this.getRow(
        context.execution_id,
        context.engine_name,
        resourceId,
      );
      if (!current) return false;

      const next: ResourceState = {
        ...stateFromRow(current),
        user_tags: merge(current.user_tags),
      };
      return this.emitWithin(
        context,
        occurredAt,
        resourceId,
        'updateResource',
        next,
        current,
      );
    });

    return run();
  }

  setWaveStatus(input: SetWaveStatusInput): number {
    const { context, resource_ids, status, wave_id } = input;
    const occurredAt = context.occurred_at ?? new Date().toISOString();

    const run = this.db.transaction(() => {
      let applied = 0;
      for (const resourceId of resource_ids) {
        const current = this.getRow(
          context.execution_id,
          context.engine_name,
          resourceId,
        );
        if (!current) continue;

        const next: ResourceState = {
          ...stateFromRow(current),
          status,
          wave_id: wave_id ?? current.wave_id,
        };
        if (
          this.emitWithin(
            context,
            occurredAt,
            resourceId,
            'updateResource',
            next,
            current,
          )
        ) {
          applied++;
        }
      }
      return applied;
    });

    return run();
  }

  deleteResource(context: EventContext, resourceId: string): boolean {
    const occurredAt = context.occurred_at ?? new Date().toISOString();

    const run = this.db.transaction(() => {
      const current = this.getRow(
        context.execution_id,
        context.engine_name,
        resourceId,
      );
      // Idempotent: a missing resource or an already-tombstoned one is a no-op,
      // so a retried/duplicate delete never appends a second event or bumps the
      // row's (updated_at, last_seq) staleness watermark.
      if (!current || current.deleted_at) return false;

      // A delete carries forward the last-known full state; `changed` is empty.
      return this.emitWithin(
        context,
        occurredAt,
        resourceId,
        'deleteResource',
        stateFromRow(current),
        current,
        /* forceChangedEmpty */ true,
      );
    });

    return run();
  }

  getRow(
    executionId: string,
    engineName: string,
    resourceId: string,
  ): ResourceRow | null {
    const raw = this.db
      .prepare(
        `SELECT * FROM resources
         WHERE resource_id = ? AND engine_name = ? AND execution_id = ?`,
      )
      .get(resourceId, engineName, executionId) as
      | Record<string, unknown>
      | undefined;
    return raw ? this.deserialiseRow(raw) : null;
  }

  listResources(filters?: {
    executionId?: string;
    engineName?: string;
    status?: string;
    includeDeleted?: boolean;
    /**
     * The executions the caller may see (R10, §7.2). Undefined is unrestricted;
     * an empty list means nothing is visible, which the predicate turns into no
     * rows rather than no filter.
     */
    visibleExecutionIds?: readonly string[];
  }): ResourceRow[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.executionId) {
      clauses.push('execution_id = ?');
      params.push(filters.executionId);
    }
    const visibility = executionScopeClause(
      'execution_id',
      filters?.visibleExecutionIds,
    );
    if (visibility) {
      clauses.push(visibility.clause);
      params.push(...visibility.params);
    }
    if (filters?.engineName) {
      clauses.push('engine_name = ?');
      params.push(filters.engineName);
    }
    if (filters?.status) {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (!filters?.includeDeleted) {
      clauses.push('deleted_at IS NULL');
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM resources ${where} ORDER BY updated_at DESC, resource_id`,
      )
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.deserialiseRow(r));
  }

  /**
   * Evaluate a widget's metrics, CloudWatch `GetMetricData`-style: one SQL query
   * per metric, returning one series per metric (or one per group value for a
   * bucketed series). The view decides the shape — `timeSeries` produces bucketed
   * (bucket, key, value) lines, bar/pie produce scalar (key, value) rows.
   */
  getMetricData(
    widget: Widget,
    /** Executions the caller may see (R10, §7.2); undefined is unrestricted. */
    visibleExecutionIds?: readonly string[],
  ): MetricSeries[] {
    const bucketed = widget.view === 'timeSeries';
    const resolvedRange = widget.timeRange
      ? resolveTimeRange(widget.timeRange, new Date())
      : undefined;

    widget.metrics.forEach((metric) => this.ensureUserTagIndexes(metric));

    return widget.metrics.flatMap((metric) => {
      const compiled = compileMetric(
        metric,
        widget.scope,
        resolvedRange,
        bucketed,
        visibleExecutionIds,
      );
      const [namespace, measure] = metric;
      const measureLabel = measure === 'Resource' ? 'Resource' : measure;
      const { groupKeys, keyColumns } = compiled;
      const rows = this.db
        .prepare(compiled.sql)
        .all(...compiled.params) as Array<
        Record<string, string | number | null>
      >;

      // An absent group value (SQL NULL or empty/whitespace) is a real bucket
      // ("resources with no value here"), so it gets a visible placeholder rather
      // than being dropped or rendered blank.
      const resolveKey = (value: string | number | null): string =>
        value === null || value === undefined || String(value).trim() === ''
          ? NO_VALUE_LABEL
          : String(value);
      const resolveKeys = (row: Record<string, string | number | null>) =>
        keyColumns.map((column) => resolveKey(row[column]));

      if (bucketed) {
        // Pivot (bucket, key, value) into one bucket-ordered line per group value.
        // Keys folding to the same placeholder must accumulate, not collide.
        const byGroup = new Map<string, Map<string, number>>();
        for (const row of rows) {
          const group = keyColumns.length ? resolveKey(row.key) : measureLabel;
          const bucket = String(row.bucket);
          const line = byGroup.get(group) ?? new Map<string, number>();
          line.set(bucket, (line.get(bucket) ?? 0) + Number(row.value ?? 0));
          byGroup.set(group, line);
        }
        return Array.from(byGroup.entries()).map(([group, line]) => ({
          label: group,
          data: Array.from(line, ([bucket, value]) => ({
            keys: [bucket],
            value,
          })),
        }));
      }

      const label = groupKeys.length
        ? `${measureLabel} by ${groupKeys.join(', ')}`
        : `${namespace} ${measureLabel}`;

      if (!keyColumns.length) {
        return [
          {
            label,
            data: rows.map((row) => ({
              keys: [],
              value: Number(row.value ?? 0),
            })),
          },
        ];
      }

      // Distinct SQL key tuples can resolve to the same placeholder tuple, so
      // merge by the resolved tuple, summing collisions.
      const byKeys = new Map<string, { keys: string[]; value: number }>();
      for (const row of rows) {
        const keys = resolveKeys(row);
        const id = JSON.stringify(keys);
        const entry = byKeys.get(id) ?? { keys, value: 0 };
        entry.value += Number(row.value ?? 0);
        byKeys.set(id, entry);
      }
      return [{ label, data: Array.from(byKeys.values()) }];
    });
  }

  getEvents(
    executionId: string,
    engineName: string,
    resourceId: string,
  ): ResourceEventRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM resource_events
         WHERE resource_id = ? AND engine_name = ? AND execution_id = ?
         ORDER BY occurred_at, seq`,
      )
      .all(resourceId, engineName, executionId) as Record<string, unknown>[];
    return rows.map((r) => this.deserialiseEvent(r));
  }

  // Computes `changed`, appends the event, and updates the projection. Must run
  // inside a transaction. Returns false when nothing changed (no event appended).
  private emitWithin(
    context: EventContext,
    occurredAt: string,
    resourceId: string,
    type: ResourceEventType,
    next: ResourceState,
    current: ResourceRow | null,
    forceChangedEmpty = false,
  ): boolean {
    // Assumes in-order arrival (callers stamp now()): `changed` is diffed against
    // the latest projection. Out-of-order events would misdescribe the move and
    // could over-count the transitions metric. Revisit if event-time ingest lands.
    const changed = forceChangedEmpty
      ? []
      : computeChanged(current ? stateFromRow(current) : null, next);

    // Skip a no-op update, but never skip a revive: re-adding a tombstoned
    // resource clears `deleted_at`, which is a real change even when the payload
    // fields are unchanged from the tombstone's carried-forward state.
    if (
      type !== 'deleteResource' &&
      changed.length === 0 &&
      current &&
      !current.deleted_at
    ) {
      return false;
    }

    const seq = this.appendEvent(
      type,
      context,
      occurredAt,
      resourceId,
      next,
      changed,
    );

    const projection: ProjectionInput = {
      type,
      seq,
      occurred_at: occurredAt,
      resource_id: resourceId,
      engine_name: context.engine_name,
      execution_id: context.execution_id,
      state: next,
    };
    const { apply, row } = projectRow(current, projection);
    if (apply && row) {
      this.upsertRow(row);
    }
    return true;
  }

  private appendEvent(
    type: ResourceEventType,
    context: EventContext,
    occurredAt: string,
    resourceId: string,
    state: ResourceState,
    changed: string[],
  ): number {
    const info = this.db
      .prepare(
        `INSERT INTO resource_events
           (type, source, resource_id, engine_name, execution_id, occurred_at, payload, changed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        type,
        context.source,
        resourceId,
        context.engine_name,
        context.execution_id,
        occurredAt,
        JSON.stringify(this.payloadOf(state)),
        JSON.stringify(changed),
      );
    return Number(info.lastInsertRowid);
  }

  private upsertRow(row: ResourceRow): void {
    this.db
      .prepare(
        `INSERT INTO resources
           (resource_id, execution_id, engine_name, name, description,
            resource_type, status, wave_id, engine_tags, user_tags,
            deleted_at, created_at, updated_at, last_seq)
         VALUES
           (@resource_id, @execution_id, @engine_name, @name, @description,
            @resource_type, @status, @wave_id, @engine_tags, @user_tags,
            @deleted_at, @created_at, @updated_at, @last_seq)
         ON CONFLICT (resource_id, engine_name, execution_id) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            resource_type = excluded.resource_type,
            status = excluded.status,
            wave_id = excluded.wave_id,
            engine_tags = excluded.engine_tags,
            user_tags = excluded.user_tags,
            deleted_at = excluded.deleted_at,
            updated_at = excluded.updated_at,
            last_seq = excluded.last_seq`,
      )
      .run({
        resource_id: row.resource_id,
        execution_id: row.execution_id,
        engine_name: row.engine_name,
        name: row.name,
        description: row.description,
        resource_type: row.resource_type,
        status: row.status,
        wave_id: row.wave_id,
        engine_tags: JSON.stringify(row.engine_tags),
        user_tags: JSON.stringify(row.user_tags),
        deleted_at: row.deleted_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
        last_seq: row.last_seq,
      });
  }

  private payloadOf(state: ResourceState) {
    return {
      name: state.name,
      description: state.description,
      resource_type: state.resource_type,
      status: state.status,
      wave_id: state.wave_id,
      engine_tags: state.engine_tags,
      user_tags: state.user_tags,
    };
  }

  private deserialiseRow(raw: Record<string, unknown>): ResourceRow {
    return {
      resource_id: raw.resource_id as string,
      execution_id: raw.execution_id as string,
      engine_name: raw.engine_name as string,
      name: raw.name as string,
      description: (raw.description as string | null) ?? null,
      resource_type: raw.resource_type as string,
      status: raw.status as ResourceRow['status'],
      wave_id: (raw.wave_id as string | null) ?? null,
      engine_tags: this.parseJson(raw.engine_tags, {}),
      user_tags: this.parseJson(raw.user_tags, {}),
      deleted_at: (raw.deleted_at as string | null) ?? null,
      created_at: raw.created_at as string,
      updated_at: raw.updated_at as string,
      last_seq: raw.last_seq as number,
    };
  }

  private deserialiseEvent(raw: Record<string, unknown>): ResourceEventRow {
    return {
      seq: raw.seq as number,
      type: raw.type as ResourceEventType,
      source: raw.source as ResourceEventRow['source'],
      resource_id: raw.resource_id as string,
      engine_name: raw.engine_name as string,
      execution_id: raw.execution_id as string,
      occurred_at: raw.occurred_at as string,
      payload: this.parseJson(raw.payload, {} as ResourceEventRow['payload']),
      changed: this.parseJson(raw.changed, [] as string[]),
    };
  }

  private parseJson<T>(value: unknown, fallback: T): T {
    if (typeof value !== 'string' || value === '') return fallback;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
}

let singleton: ResourceRegistryStore | undefined;

/**
 * The per-engine dimension map is in-memory, so all callers must share one
 * instance for a dimension registered at discovery to be visible at ingest. The
 * map is rehydrated from persisted engine records at startup — see
 * `rehydrateRegistryDimensions` in the engines bootstrap.
 */
export function getResourceRegistryStore(): ResourceRegistryStore {
  return (singleton ??= new ResourceRegistryStore());
}
