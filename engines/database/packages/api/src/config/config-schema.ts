/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * The unified engine-configuration contract (engine side).
 *
 * An engine OPTIONALLY exposes a list of configuration settings (the SCHEMA)
 * plus their current values over `GET /.mat/config`, and accepts updates over
 * `PUT /.mat/config`. The MAT platform renders a settings form per engine from
 * this schema and proxies updates back to the engine, which OWNS persistence.
 *
 * This is an HTTP/runtime contract only — the MAT platform declares its own
 * mirror of these types; there is no shared TypeScript import across the
 * engine / platform workspace boundary.
 */

/** The control types a setting can be rendered as. */
export const SettingTypeSchema = z.enum(['boolean', 'text', 'select']);
export type SettingType = z.infer<typeof SettingTypeSchema>;

/** A single option for a `select` setting. */
export const SettingOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
});

/** A JSON-serialisable setting value. */
export const SettingValueSchema = z.union([z.string(), z.boolean()]);
export type SettingValue = z.infer<typeof SettingValueSchema>;

/**
 * Declarative description of one configurable setting. `default` is applied when
 * no persisted value exists. `options` is required for (and only meaningful to)
 * `select` settings.
 */
export const SettingDefSchema = z.object({
  key: z.string(),
  type: SettingTypeSchema,
  label: z.string(),
  description: z.string().optional(),
  default: SettingValueSchema,
  options: z.array(SettingOptionSchema).optional(),
});
export type SettingDef = z.infer<typeof SettingDefSchema>;

/** The `GET /.mat/config` response and the `PUT` response body. */
export const EngineConfigSchema = z.object({
  settings: z.array(SettingDefSchema),
  values: z.record(z.string(), SettingValueSchema),
});
export type EngineConfig = z.infer<typeof EngineConfigSchema>;

/** The `PUT /.mat/config` request body. */
export const EngineConfigUpdateSchema = z.object({
  values: z.record(z.string(), SettingValueSchema),
});
export type EngineConfigUpdate = z.infer<typeof EngineConfigUpdateSchema>;

/** Setting key for the AWS Pricing Calculator integration toggle. */
export const ENABLE_PRICING_CALCULATOR_KEY = 'enablePricingCalculator';

/**
 * The settings this engine declares, rendered on the MAT platform under
 * Admin → Engines → "<engine>" → Settings.
 */
export const ENGINE_SETTINGS: SettingDef[] = [
  {
    key: ENABLE_PRICING_CALCULATOR_KEY,
    type: 'boolean',
    label: 'Enable AWS pricing calculator',
    description:
      'When enabled, your assessment results display a "AWS Pricing Calculator" link per row to open a pre-filled estimate. Note: Your assessment data is sent to an external tool AWS Pricing Calculator for this integration. When disabled, no data is sent to the AWS Pricing Calculator.',
    default: false,
  },
];

/** The default values map derived from the declared settings' `default`s. */
export function defaultConfigValues(
  settings: SettingDef[] = ENGINE_SETTINGS,
): Record<string, SettingValue> {
  return Object.fromEntries(settings.map((s) => [s.key, s.default]));
}
