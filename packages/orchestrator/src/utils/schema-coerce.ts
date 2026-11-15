/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Schema-based input coercion utilities.
 *
 * BPMN plain-text input parameters (`$body`) are always strings at runtime,
 * but engine tasks may expect numbers, integers, or booleans according to
 * their JSON Schema. These utilities recursively coerce string values to
 * match the expected types.
 */

/**
 * Coerces input values to match the expected types from a JSON Schema.
 *
 * If no schema is provided or a property isn't in the schema, the value is
 * passed through unchanged.
 */
export function coerceInputToSchema(
  input: Record<string, unknown>,
  schema?: Record<string, unknown>,
): Record<string, unknown> {
  if (!schema) return input;

  const properties = schema.properties as
    | Record<string, Record<string, unknown>>
    | undefined;
  if (!properties) return input;

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    const propSchema = properties[key];
    if (!propSchema) {
      result[key] = value;
      continue;
    }

    result[key] = coerceValueToSchema(value, propSchema);
  }

  return result;
}

/**
 * Recursively coerces a value to match a JSON Schema definition.
 * Handles primitives, objects, and arrays.
 */
function coerceValueToSchema(
  value: unknown,
  schema: Record<string, unknown>,
): unknown {
  const schemaType = schema.type as string | undefined;
  if (!schemaType) return value;

  // String values → coerce to target primitive type
  if (typeof value === 'string') {
    return coercePrimitive(value, schemaType);
  }

  // Object values → recurse into properties
  if (
    schemaType === 'object' &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  ) {
    const objProperties = schema.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    if (!objProperties) return value;

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const propSchema = objProperties[k];
      result[k] = propSchema ? coerceValueToSchema(v, propSchema) : v;
    }
    return result;
  }

  // Array values → coerce each item using the items schema
  if (schemaType === 'array' && Array.isArray(value)) {
    const itemsSchema = schema.items as Record<string, unknown> | undefined;
    if (!itemsSchema) return value;
    return value.map((item) => coerceValueToSchema(item, itemsSchema));
  }

  return value;
}

/** Coerces a single string value to the target JSON Schema primitive type. */
function coercePrimitive(value: string, targetType: string): unknown {
  switch (targetType) {
    case 'number':
    case 'integer': {
      const num = Number(value);
      if (!isNaN(num) && isFinite(num)) {
        return targetType === 'integer' ? Math.trunc(num) : num;
      }
      return value;
    }
    case 'boolean':
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    case 'null':
      if (value === 'null' || value === '') return null;
      return value;
    default:
      return value;
  }
}
