/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import type { User } from ':mat/common';
import { publicProcedure } from '../../init.js';
import { visibleExecutionIds } from '../../authz/visibility.js';
import {
  type AuthzContext,
  globalPermissions,
  principalFromCaller,
} from '../../authz/decide.js';
import { matches } from '../../authz/match.js';
import { getResourceRegistryStore } from '../../services/resource-registry/index.js';
import { listDefaultDashboards } from '../../services/resource-registry/default-dashboards.js';
import { DashboardStore } from '../../services/dashboard-store.js';
import {
  ListResourcesInputSchema,
  ListResourcesOutputSchema,
  RegistryStatusSchema,
  TagResourceOutputSchema,
  TagResourceRequestSchema,
  UntagResourceRequestSchema,
  type EventContext,
} from '../../schema/resource-registry.js';
import {
  RegistryUnavailableError,
  registryStatus,
} from '../../services/resource-registry/db.js';
import {
  DeleteDashboardInputSchema,
  DeleteDashboardOutputSchema,
  EvaluateWidgetInputSchema,
  EvaluateWidgetOutputSchema,
  ListDashboardsInputSchema,
  ListDashboardsOutputSchema,
  ListDimensionsOutputSchema,
  ListDimensionValuesInputSchema,
  ListDimensionValuesOutputSchema,
  SaveDashboardInputSchema,
  SaveDashboardOutputSchema,
} from '../../schema/metrics.js';

const registry = getResourceRegistryStore();
const dashboardStore = new DashboardStore();

// An unmigratable registry is an operator-fixable state, not a bad request. The
// frontend reads `getRegistryStatus` for the detail and the remediation.
function registryError(err: unknown, fallback: string): TRPCError {
  if (err instanceof RegistryUnavailableError) {
    return new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message });
  }
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: err instanceof Error ? err.message : fallback,
  });
}

// Never fails: the whole point is to report a registry that could not be opened.
export const getRegistryStatus = publicProcedure
  .output(RegistryStatusSchema)
  .query(() => registryStatus());

export const listResources = publicProcedure
  .input(ListResourcesInputSchema)
  .output(ListResourcesOutputSchema)
  .query(async ({ input, ctx }) => {
    try {
      const resources = registry.listResources({
        ...input,
        ...(await visibilityFilter(ctx)),
      });
      return { resources, total: resources.length };
    } catch (err) {
      throw registryError(err, 'Could not list resources');
    }
  });

export const listDimensions = publicProcedure
  .output(ListDimensionsOutputSchema)
  .query(() => {
    try {
      return { dimensions: registry.listDimensions() };
    } catch (err) {
      throw registryError(err, 'Could not list dimensions');
    }
  });

const userContext = (input: {
  engineName: string;
  executionId: string;
}): EventContext => ({
  source: 'user',
  engine_name: input.engineName,
  execution_id: input.executionId,
});

// Upserts the tags it carries, leaving keys it does not name — and engine-owned
// `engine_tags` — untouched. Written as a `user`-sourced event.
export const tagResource = publicProcedure
  .input(TagResourceRequestSchema)
  .output(TagResourceOutputSchema)
  .mutation(({ input }) => {
    try {
      return {
        updated: registry.tagResource({
          context: userContext(input),
          resource_id: input.resourceId,
          tags: input.tags,
        }),
      };
    } catch (err) {
      throw registryError(err, 'Could not update resource tags');
    }
  });

export const untagResource = publicProcedure
  .input(UntagResourceRequestSchema)
  .output(TagResourceOutputSchema)
  .mutation(({ input }) => {
    try {
      return {
        updated: registry.untagResource({
          context: userContext(input),
          resource_id: input.resourceId,
          tag_keys: input.tagKeys,
        }),
      };
    } catch (err) {
      throw registryError(err, 'Could not remove resource tags');
    }
  });

// The platform default plus each engine's shipped default plus every saved user
// dashboard, filtered by source/sourceNames.
export const listDashboards = publicProcedure
  .input(ListDashboardsInputSchema)
  .output(ListDashboardsOutputSchema)
  .query(async ({ input }) => {
    const defaults = listDefaultDashboards(input);

    // User dashboards have no sourceName, so a sourceNames filter excludes them.
    const includeUser =
      (!input.source || input.source === 'user') && !input.sourceNames;
    const user = includeUser
      ? (await dashboardStore.list()).map((dashboard) => ({
          source: 'user' as const,
          dashboard,
        }))
      : [];

    return { dashboards: [...defaults, ...user] };
  });

export const saveDashboard = publicProcedure
  .input(SaveDashboardInputSchema)
  .output(SaveDashboardOutputSchema)
  .mutation(async ({ input, ctx }) => {
    if (input.dashboard.id) {
      await assertDashboardWritable(input.dashboard.id, ctx);
    }
    return {
      // Ownership is recorded by the server, never taken from the client: a
      // dashboard used to be editable by anyone who knew its id (§7.3).
      dashboard: await dashboardStore.save({
        ...input.dashboard,
        createdBy: ctx.authenticatedUser?.username,
      }),
    };
  });

export const deleteDashboard = publicProcedure
  .input(DeleteDashboardInputSchema)
  .output(DeleteDashboardOutputSchema)
  .mutation(async ({ input, ctx }) => {
    await assertDashboardWritable(input.id, ctx);
    return { deleted: await dashboardStore.delete(input.id) };
  });

/**
 * A user dashboard is writable by the person who saved it, or by a holder of the
 * platform dashboard permissions (§7.3).
 *
 * Dashboards saved before `createdBy` existed have no owner and are treated as
 * platform-managed: everyone sees them, only `platform:dashboard.edit` /
 * `.delete` holders change them. An id with no dashboard behind it is left to the
 * store, which reports "not found" as a no-op rather than an error.
 */
async function assertDashboardWritable(
  id: string,
  ctx: AuthzContext & { authenticatedUser?: User },
): Promise<void> {
  const existing = await dashboardStore.get(id);
  if (!existing) return;

  const principal = principalFromCaller(ctx.authenticatedUser, ctx);
  if (
    principal.mode === 'user' &&
    existing.createdBy &&
    existing.createdBy === principal.userId
  ) {
    return;
  }

  const granted = globalPermissions(principal);
  if (matches(granted, 'platform:dashboard.edit')) return;

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: existing.createdBy
      ? 'This dashboard belongs to another user'
      : 'This dashboard is platform-managed',
  });
}

/** The registry read scope for this request, as `listResources` filters take it. */
async function visibilityFilter(ctx: {
  authenticatedUser?: User;
}): Promise<{ visibleExecutionIds?: readonly string[] }> {
  const scope = await visibleExecutionScope(ctx);
  return scope === undefined ? {} : { visibleExecutionIds: scope };
}

/**
 * Executions this caller may see, as the registry read paths take them:
 * `undefined` for an unrestricted caller, otherwise the (possibly empty) list.
 */
async function visibleExecutionScope(ctx: {
  authenticatedUser?: User;
}): Promise<readonly string[] | undefined> {
  const scope = await visibleExecutionIds(ctx.authenticatedUser, ctx);
  return scope === 'all' ? undefined : [...scope];
}

// An unknown dimension fails the allowlist; surface that as BAD_REQUEST.
export const listDimensionValues = publicProcedure
  .input(ListDimensionValuesInputSchema)
  .output(ListDimensionValuesOutputSchema)
  .query(async ({ input, ctx }) => {
    try {
      return registry.listDimensionValues(
        input.dimension,
        undefined,
        await visibleExecutionScope(ctx),
      );
    } catch (err) {
      throw registryError(err, 'Unknown dimension');
    }
  });

// A malformed metric (unknown dimension, bad statistic/measure pairing) surfaces
// as BAD_REQUEST rather than a 500.
export const getMetricData = publicProcedure
  .input(EvaluateWidgetInputSchema)
  .output(EvaluateWidgetOutputSchema)
  .query(async ({ input, ctx }) => {
    try {
      return {
        series: registry.getMetricData(
          input.widget,
          await visibleExecutionScope(ctx),
        ),
      };
    } catch (err) {
      throw registryError(err, 'Invalid widget');
    }
  });
