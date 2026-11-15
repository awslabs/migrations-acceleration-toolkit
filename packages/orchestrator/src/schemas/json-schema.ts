/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * JSON Schema Zod Schema
 *
 * Defines a Zod schema for validating JSON Schema objects.
 * This is used for workflow input/output schemas.
 *
 * Based on JSON Schema Draft 7 specification.
 * Uses Zod 4 getter pattern for recursive type inference.
 */

import { z } from 'zod';

/**
 * JSON Schema primitive literal types
 */
const JsonSchemaLiteralSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

/**
 * JSON Schema type enum
 */
const JsonSchemaTypeSchema = z.enum([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);

/**
 * JSON Schema Zod schema
 * Uses getter pattern for recursive type inference (Zod 4)
 */
export const JsonSchemaSchema = z.object({
  // Type definition
  type: JsonSchemaTypeSchema.optional(),

  // Metadata
  title: z.string().optional(),
  description: z.string().optional(),
  $schema: z.string().optional(),
  $id: z.string().optional(),
  $ref: z.string().optional(),

  // Object properties (non-recursive)
  required: z.array(z.string()).optional(),
  minProperties: z.number().int().nonnegative().optional(),
  maxProperties: z.number().int().nonnegative().optional(),

  // Array properties (non-recursive)
  minItems: z.number().int().nonnegative().optional(),
  maxItems: z.number().int().nonnegative().optional(),
  uniqueItems: z.boolean().optional(),

  // String properties
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  pattern: z.string().optional(),
  format: z.string().optional(),

  // Number properties
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  exclusiveMinimum: z.union([z.number(), z.boolean()]).optional(),
  exclusiveMaximum: z.union([z.number(), z.boolean()]).optional(),
  multipleOf: z.number().positive().optional(),

  // Enum and const
  enum: z.array(JsonSchemaLiteralSchema).optional(),
  const: JsonSchemaLiteralSchema.optional(),

  // Default value
  default: z.unknown().optional(),

  // Examples
  examples: z.array(z.unknown()).optional(),

  // Recursive object properties (using getters)
  get $defs() {
    return z.record(z.string(), JsonSchemaSchema).optional();
  },
  get definitions() {
    return z.record(z.string(), JsonSchemaSchema).optional();
  },
  get properties() {
    return z.record(z.string(), JsonSchemaSchema).optional();
  },
  get additionalProperties() {
    return z.union([z.boolean(), JsonSchemaSchema]).optional();
  },
  get patternProperties() {
    return z.record(z.string(), JsonSchemaSchema).optional();
  },
  get propertyNames() {
    return JsonSchemaSchema.optional();
  },

  // Recursive array properties
  get items() {
    return z.union([JsonSchemaSchema, z.array(JsonSchemaSchema)]).optional();
  },
  get additionalItems() {
    return z.union([z.boolean(), JsonSchemaSchema]).optional();
  },
  get contains() {
    return JsonSchemaSchema.optional();
  },

  // Recursive composition
  get allOf() {
    return z.array(JsonSchemaSchema).optional();
  },
  get anyOf() {
    return z.array(JsonSchemaSchema).optional();
  },
  get oneOf() {
    return z.array(JsonSchemaSchema).optional();
  },
  get not() {
    return JsonSchemaSchema.optional();
  },

  // Recursive conditional
  get if() {
    return JsonSchemaSchema.optional();
  },
  get then() {
    return JsonSchemaSchema.optional();
  },
  get else() {
    return JsonSchemaSchema.optional();
  },
});

/**
 * TypeScript type inferred from the Zod schema
 */
export type JsonSchema = z.infer<typeof JsonSchemaSchema>;
