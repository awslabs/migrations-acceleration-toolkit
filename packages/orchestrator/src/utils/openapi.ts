/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import SwaggerParser from '@apidevtools/swagger-parser';
import type { OpenAPI, OpenAPIV3 } from 'openapi-types';
import YAML from 'yaml';

/**
 * Error thrown when circular references are detected in the OpenAPI spec
 */
export class CircularReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CircularReferenceError';
  }
}

/**
 * Parsed and dereferenced OpenAPI specification
 */
export interface DereferencedOpenApiSpec {
  /** The dereferenced OpenAPI document */
  spec: OpenAPIV3.Document;
  /** Original URL the spec was fetched from */
  sourceUrl: string;
}

/**
 * Extracted task schemas from OpenAPI spec
 */
export interface TaskSchemas {
  /** Input schema (from request body) - fully resolved, no $refs */
  inputSchema?: Record<string, unknown>;
  /** Output schema (from response body) - fully resolved, no $refs */
  outputSchema?: Record<string, unknown>;
}

/**
 * Protocol type for task API
 */
export type TaskProtocol = 'rest-json' | 'trpc';

/**
 * Type guard to check if an object is an OpenAPI reference
 */
const isRef = (obj: unknown): obj is OpenAPIV3.ReferenceObject =>
  !!obj && typeof obj === 'object' && '$ref' in obj;

/**
 * Type guard to check if an object is an OpenAPI schema object
 */
const isSchemaObj = (obj: unknown): obj is OpenAPIV3.SchemaObject =>
  !!obj &&
  typeof obj === 'object' &&
  ('type' in obj ||
    'allOf' in obj ||
    'oneOf' in obj ||
    'anyOf' in obj ||
    'not' in obj ||
    'properties' in obj ||
    'items' in obj);

/**
 * Get a nested value from an object using a path array
 * Replacement for lodash's _.get
 */
function getByPath(obj: unknown, path: string[]): unknown {
  let current: unknown = obj;
  for (const key of path) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Resolve a $ref string to the actual schema object in the spec
 *
 * @param spec - The OpenAPI document
 * @param ref - The $ref string (e.g., "#/components/schemas/MySchema")
 * @returns The resolved schema object
 * @throws Error if the ref cannot be resolved
 */
function resolveSchemaRef(
  spec: OpenAPIV3.Document,
  ref: string,
): OpenAPIV3.SchemaObject {
  // Parse the ref path - remove leading "#/" and split by "/"
  // Also handle JSON pointer escaping (~0 for ~ and ~1 for /)
  const refParts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));

  const resolved = getByPath(spec, refParts);

  if (!resolved) {
    throw new Error(`Unable to resolve ref ${ref} in spec`);
  }

  if (!isSchemaObj(resolved) && !isRef(resolved)) {
    throw new Error(`Expected ref to resolve to a schema: ${ref}`);
  }

  // If the resolved value is itself a ref, resolve it recursively
  if (isRef(resolved)) {
    return resolveSchemaRef(spec, resolved.$ref);
  }

  return resolved as OpenAPIV3.SchemaObject;
}

/**
 * Recursively resolve all $refs in a schema object, producing a standalone schema
 * with no references.
 *
 * @param spec - The OpenAPI document (used to resolve refs)
 * @param schema - The schema to resolve (may contain $refs)
 * @param seen - Set of refs already being resolved (for circular detection)
 * @returns A new schema object with all refs resolved
 */
function resolveSchemaRefs(
  spec: OpenAPIV3.Document,
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  seen: Set<string> = new Set(),
): OpenAPIV3.SchemaObject {
  // If it's a reference, resolve it
  if (isRef(schema)) {
    if (seen.has(schema.$ref)) {
      throw new CircularReferenceError(
        `Circular reference detected: ${schema.$ref}`,
      );
    }
    seen.add(schema.$ref);
    const resolved = resolveSchemaRef(spec, schema.$ref);
    return resolveSchemaRefs(spec, resolved, new Set(seen));
  }

  // Create a new object to avoid mutating the original
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(schema)) {
    if (value === null || value === undefined) {
      result[key] = value;
      continue;
    }

    // Handle arrays (e.g., allOf, oneOf, anyOf, items in array)
    if (Array.isArray(value)) {
      result[key] = value.map((item) => {
        if (isRef(item) || isSchemaObj(item)) {
          return resolveSchemaRefs(spec, item, new Set(seen));
        }
        return item;
      });
      continue;
    }

    // Handle nested objects that could be schemas or refs
    if (typeof value === 'object') {
      if (isRef(value)) {
        result[key] = resolveSchemaRefs(spec, value, new Set(seen));
      } else if (isSchemaObj(value)) {
        result[key] = resolveSchemaRefs(spec, value, new Set(seen));
      } else if (key === 'properties' || key === 'additionalProperties') {
        // Properties is a map of property names to schemas
        const props: Record<string, unknown> = {};
        for (const [propName, propSchema] of Object.entries(
          value as Record<string, unknown>,
        )) {
          if (isRef(propSchema) || isSchemaObj(propSchema)) {
            props[propName] = resolveSchemaRefs(
              spec,
              propSchema as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
              new Set(seen),
            );
          } else {
            props[propName] = propSchema;
          }
        }
        result[key] = props;
      } else {
        // Other objects (like example values) - just copy
        result[key] = value;
      }
      continue;
    }

    // Primitive values - just copy
    result[key] = value;
  }

  return result as OpenAPIV3.SchemaObject;
}

/**
 * Supported OpenAPI spec formats
 */
export type OpenApiFormat = 'json' | 'yaml';

/**
 * Result of fetching an OpenAPI spec (before dereferencing)
 */
interface FetchedOpenApiSpec {
  /** The parsed OpenAPI document */
  spec: OpenAPI.Document;
  /** URL the spec was fetched from */
  sourceUrl: string;
}

/**
 * Fetch and dereference an OpenAPI spec from a base URL (without extension).
 * This function fetches both JSON (.json) and YAML (.yaml) formats in parallel.
 * If both succeed, JSON is preferred. If both fail, an error is thrown.
 * This resolves all $ref references in the spec to produce a standalone document.
 *
 * @param baseUrl - Base URL to fetch the OpenAPI spec from (without extension, e.g., http://localhost:3000/.mat/openapi)
 * @returns The dereferenced OpenAPI spec
 * @throws CircularReferenceError if circular references are detected
 * @throws Error if neither JSON nor YAML spec is available
 */
export async function fetchAndDereferenceOpenApiSpec(
  baseUrl: string,
): Promise<DereferencedOpenApiSpec> {
  const jsonUrl = `${baseUrl}.json`;
  const yamlUrl = `${baseUrl}.yaml`;

  // Fetch both JSON and YAML in parallel
  const [jsonResult, yamlResult] = await Promise.allSettled([
    fetchOpenApiSpec(jsonUrl, 'json'),
    fetchOpenApiSpec(yamlUrl, 'yaml'),
  ]);

  // Determine which spec to use: prefer JSON if it succeeded, otherwise use YAML
  let fetchedSpec: FetchedOpenApiSpec;

  if (jsonResult.status === 'fulfilled') {
    fetchedSpec = jsonResult.value;
  } else if (yamlResult.status === 'fulfilled') {
    console.log(
      `OpenAPI JSON spec not available at ${jsonUrl}, using YAML from ${yamlUrl}`,
    );
    fetchedSpec = yamlResult.value;
  } else {
    // Both failed - throw an error with details from both attempts
    const jsonError =
      jsonResult.reason instanceof Error
        ? jsonResult.reason.message
        : String(jsonResult.reason);
    const yamlError =
      yamlResult.reason instanceof Error
        ? yamlResult.reason.message
        : String(yamlResult.reason);
    throw new Error(
      `Failed to fetch OpenAPI spec from ${baseUrl}. JSON error: ${jsonError}. YAML error: ${yamlError}`,
    );
  }

  // Dereference the spec
  return dereferenceOpenApiSpec(fetchedSpec.spec, fetchedSpec.sourceUrl);
}

/**
 * Fetch and parse an OpenAPI spec from a URL with a specific format.
 * This is an internal helper function that only fetches and parses, without dereferencing.
 *
 * @param url - Full URL to fetch the OpenAPI spec from (including extension)
 * @param format - The format of the spec ('json' or 'yaml')
 * @returns The parsed OpenAPI spec (not dereferenced)
 */
async function fetchOpenApiSpec(
  url: string,
  format: OpenApiFormat,
): Promise<FetchedOpenApiSpec> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch OpenAPI spec from ${url}: ${response.status} ${response.statusText}`,
    );
  }

  // Parse the spec based on format
  const rawText = await response.text();
  const spec =
    format === 'yaml'
      ? (YAML.parse(rawText) as OpenAPI.Document)
      : (JSON.parse(rawText) as OpenAPI.Document);

  return { spec, sourceUrl: url };
}

/**
 * Dereference an OpenAPI spec document.
 * This resolves all $ref references in the spec to produce a standalone document.
 *
 * @param spec - The parsed OpenAPI document
 * @param sourceUrl - The URL the spec was fetched from (for error messages)
 * @returns The dereferenced OpenAPI spec
 * @throws CircularReferenceError if circular references are detected
 */
export async function dereferenceOpenApiSpec(
  spec: OpenAPI.Document,
  sourceUrl: string,
): Promise<DereferencedOpenApiSpec> {
  try {
    // Dereference the spec - this resolves all $ref references
    // Pass circular: false to throw an error on circular references
    const dereferencedSpec = (await SwaggerParser.dereference(spec, {
      dereference: {
        circular: false, // Throw error on circular references
      },
    })) as OpenAPIV3.Document;

    return {
      spec: dereferencedSpec,
      sourceUrl,
    };
  } catch (error) {
    // Check if the error is about circular references
    if (
      error instanceof Error &&
      error.message.toLowerCase().includes('circular')
    ) {
      throw new CircularReferenceError(
        `Circular references detected in OpenAPI spec from ${sourceUrl}. Circular references are not supported.`,
      );
    }

    throw error;
  }
}

/**
 * Extract input and output schemas for a task from a dereferenced OpenAPI spec.
 * The returned schemas are fully resolved with no $ref references.
 *
 * - Input schema is extracted from the POST request body
 * - Output schema is extracted from the 200/201 response body
 *   - For tRPC protocol, the actual data is nested under `result.data`
 *
 * @param spec - The dereferenced OpenAPI spec
 * @param taskPath - The API path for the task (e.g., /api/add)
 * @param protocol - The protocol used by the task (rest-json or trpc)
 * @returns The extracted input and output schemas (fully resolved)
 */
export function extractTaskSchemas(
  spec: OpenAPIV3.Document,
  taskPath: string,
  protocol: TaskProtocol = 'rest-json',
): TaskSchemas {
  const result: TaskSchemas = {};

  const pathItem = spec.paths?.[taskPath];
  if (!pathItem) {
    console.warn(`Path ${taskPath} not found in OpenAPI spec`);
    return result;
  }

  const postOperation = pathItem.post;
  if (!postOperation) {
    console.warn(`POST operation not found for path ${taskPath}`);
    return result;
  }

  // Extract input schema from request body
  const inputSchema = extractInputSchema(postOperation);
  if (inputSchema) {
    // Resolve any remaining refs in the input schema
    const resolvedInput = resolveSchemaRefs(spec, inputSchema) as Record<
      string,
      unknown
    >;
    // Validate that input schema has type: object at top level
    if (isObjectSchema(resolvedInput)) {
      result.inputSchema = resolvedInput;
    } else {
      console.warn(
        `Input schema for ${taskPath} does not have type: object at top level, skipping`,
      );
    }
  }

  // Extract output schema from response body
  const outputSchema = extractOutputSchema(postOperation, protocol);
  if (outputSchema) {
    // Resolve any remaining refs in the output schema
    const resolvedOutput = resolveSchemaRefs(spec, outputSchema) as Record<
      string,
      unknown
    >;
    // Validate that output schema has type: object at top level
    if (isObjectSchema(resolvedOutput)) {
      result.outputSchema = resolvedOutput;
    } else {
      console.warn(
        `Output schema for ${taskPath} does not have type: object at top level, skipping`,
      );
    }
  }

  return result;
}

/**
 * Check if a schema is an object schema (has type: object at top level)
 */
function isObjectSchema(schema: Record<string, unknown>): boolean {
  return schema.type === 'object';
}

/**
 * Extract input schema from a POST operation's request body.
 * For MAT tasks, the input is nested under the 'input' property.
 */
function extractInputSchema(
  operation: OpenAPIV3.OperationObject,
): OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined {
  const requestBody = operation.requestBody as
    | OpenAPIV3.RequestBodyObject
    | undefined;
  if (!requestBody) {
    return undefined;
  }

  const content = requestBody.content;
  if (!content) {
    return undefined;
  }

  const jsonContent = content['application/json'];
  if (!jsonContent) {
    return undefined;
  }

  const schema = jsonContent.schema as
    | OpenAPIV3.SchemaObject
    | OpenAPIV3.ReferenceObject
    | undefined;
  if (!schema) {
    return undefined;
  }

  // For MAT tasks, the input is nested under the 'input' property
  // Extract just the input schema if it exists
  if (!isRef(schema) && schema.properties?.input) {
    return schema.properties.input as
      | OpenAPIV3.SchemaObject
      | OpenAPIV3.ReferenceObject;
  }

  return schema;
}

/**
 * Extract output schema from a POST operation's response body.
 * Looks for 200 or 201 response with application/json content.
 *
 * For tRPC protocol, the actual data is nested under `result.data`,
 * so we extract `properties.result.properties.data` from the response schema.
 *
 * @param operation - The POST operation object
 * @param protocol - The protocol used (rest-json or trpc)
 */
function extractOutputSchema(
  operation: OpenAPIV3.OperationObject,
  protocol: TaskProtocol = 'rest-json',
): OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined {
  const responses = operation.responses;
  if (!responses) {
    return undefined;
  }

  // Try 200 first, then 201
  const successResponse = (responses['200'] || responses['201']) as
    | OpenAPIV3.ResponseObject
    | undefined;
  if (!successResponse) {
    return undefined;
  }

  const content = successResponse.content;
  if (!content) {
    return undefined;
  }

  const jsonContent = content['application/json'];
  if (!jsonContent) {
    return undefined;
  }

  const schema = jsonContent.schema as
    | OpenAPIV3.SchemaObject
    | OpenAPIV3.ReferenceObject
    | undefined;

  if (!schema) {
    return undefined;
  }

  // For tRPC protocol, the actual data is nested under result.data
  // The response schema looks like: { result: { data: <actual output> } }
  if (protocol === 'trpc' && !isRef(schema)) {
    const resultProp = schema.properties?.result as
      | OpenAPIV3.SchemaObject
      | OpenAPIV3.ReferenceObject
      | undefined;

    if (resultProp && !isRef(resultProp)) {
      const dataProp = resultProp.properties?.data as
        | OpenAPIV3.SchemaObject
        | OpenAPIV3.ReferenceObject
        | undefined;

      if (dataProp) {
        return dataProp;
      }
    }

    // If we couldn't find result.data, fall back to the full schema
    console.warn(
      'tRPC response schema does not have expected result.data structure, using full schema',
    );
  }

  return schema;
}
