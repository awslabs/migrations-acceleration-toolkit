/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { z } from 'zod';
import { POLICY } from '../authz/policy.js';

const SystemVersionSchema = z.object({
  platform: z.string(),
  commit: z.string().optional(),
  builtAt: z.string().optional(),
});

export const getVersion = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'system_version',
      description:
        'Return the running MAT platform version, build commit, and build timestamp.',
    },
  })
  .output(SystemVersionSchema)
  .query(() => ({
    platform: process.env.MAT_PLATFORM_VERSION ?? 'dev',
    commit: process.env.MAT_GIT_COMMIT_SHORT,
    builtAt: process.env.MAT_BUILD_TIMESTAMP,
  }));

/**
 * What each API call requires, so the console can gate a control on the permission
 * that control's own call is checked against.
 *
 * Hand-copying permission strings into components is how a gate drifts from the check:
 * the Cancel button was gated on `platform:migration.cancel` while its call went
 * through `migrations.update` (`migration:details.edit`) — wrong in both directions,
 * and nothing failed until someone tried it. With this, a component names the
 * **procedure it calls** and the answer comes from the same table the plugin enforces.
 *
 * `public` in the same sense as `users.getCurrentUser`: it describes the *shape* of the
 * policy — which permission gates which endpoint — and reveals nothing about who holds
 * what. A caller learns only what they would already learn by being refused.
 */
const ActionPermissionsSchema = z.object({
  actions: z.array(
    z.object({
      /** The procedure path, exactly as the client calls it. */
      path: z.string(),
      /** How the check is scoped. `public`/`callback` need nothing. */
      kind: z.enum([
        'public',
        'global',
        'migration',
        'engineTask',
        'filtered',
        'callback',
      ]),
      /** The permission required, absent for `public`/`callback` and some engine tasks. */
      permission: z.string().optional(),
    }),
  ),
});

export const getActionPermissions = publicProcedure
  .output(ActionPermissionsSchema)
  .query(() => ({
    actions: Object.entries(POLICY).map(([path, entry]) => ({
      path,
      kind: entry.kind,
      permission: 'permission' in entry ? entry.permission : undefined,
    })),
  }));
