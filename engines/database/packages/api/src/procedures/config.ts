/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * tRPC procedures that expose this engine's configuration VALUES to its own
 * pilet (same-origin). The authoritative config schema + persistence live in
 * `config/` and are also served over `GET/PUT /.mat/config` for the MAT platform
 * to manage. The pilet only needs the current values (e.g. the AWS Pricing
 * Calculator toggle) plus a live signal when they change.
 */
import { z } from 'zod';

import { publicProcedure } from '../init.js';
import { SettingValueSchema } from '../config/config-schema.js';
import { configEvents, readConfigValues } from '../config/config-store.js';

const ConfigValuesSchema = z.record(z.string(), SettingValueSchema);

/** Current persisted config values, merged over declared defaults. */
export const getConfig = publicProcedure
  .output(z.object({ values: ConfigValuesSchema }))
  .query(async () => {
    return { values: await readConfigValues() };
  });

/**
 * Live config subscription: yields the current values immediately, then again
 * every time the config is written (via `PUT /.mat/config` from the platform).
 * Lets an open pilet reflect a setting change without a manual reload.
 */
export const onConfigChange = publicProcedure.subscription(
  async function* (opts) {
    // Emit the current values right away so a late subscriber is in sync.
    yield { values: await readConfigValues() };

    // Then bridge the EventEmitter into the async generator. Buffer events that
    // arrive between yields so none are dropped.
    const pending: Array<Record<string, z.infer<typeof SettingValueSchema>>> =
      [];
    let notify: (() => void) | null = null;
    const onChange = (
      values: Record<string, z.infer<typeof SettingValueSchema>>,
    ) => {
      pending.push(values);
      notify?.();
    };
    configEvents.on('change', onChange);

    try {
      while (!opts.signal?.aborted) {
        if (pending.length === 0) {
          await new Promise<void>((resolve) => {
            notify = resolve;
            // Also wake on abort so we don't hang forever after unsubscribe.
            opts.signal?.addEventListener('abort', () => resolve(), {
              once: true,
            });
          });
          notify = null;
        }
        while (pending.length > 0) {
          yield { values: pending.shift() as Record<string, unknown> };
        }
      }
    } finally {
      configEvents.off('change', onChange);
    }
  },
);
