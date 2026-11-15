/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IItem } from 'bpmn-server';
import { parseWorkflowName } from './workflow.js';

// ─── Constants ───────────────────────────────────────────────────────────────

/** Maximum allowed nesting depth for CallActivity chains. */
export const MAX_RECURSION_DEPTH = 10;

/** Maximum times the same workflow can appear in a single call chain. */
export const MAX_SAME_WORKFLOW_OCCURRENCES = 3;

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * Parsed calledElement reference.
 *
 * The `calledElement` attribute on a CallActivity BPMN element uses the
 * `workflowId:version` format (e.g., "mat-core:add-numbers:1.0.0").
 * This is the same format used by `FilesystemModelsDatastore.getSource()`
 * and `renderWorkflowName()`.
 */
export interface CalledWorkflowRef {
  workflowId: string;
  version: string;
}

/** CallActivity metadata stored in instance data under $metadata. */
export interface CallActivityMetadata {
  calledWorkflowId: string;
  calledWorkflowVersion: string;
  calledWorkflowName: string;
  childInstanceId: string | null;
}

// ─── CalledElement Parsing ───────────────────────────────────────────────────

/**
 * Extract the called workflow reference from a CallActivity's `calledElement`
 * attribute. The `calledElement` must be in `workflowId:version` format
 * (e.g., "mat-core:add-numbers:1.0.0").
 *
 * This uses the same `parseWorkflowName` function used by
 * `FilesystemModelsDatastore.getSource()`, which splits on the LAST colon
 * to separate workflowId from version.
 *
 * @param item - The bpmn-server item for the CallActivity
 * @returns The parsed CalledWorkflowRef, or null if calledElement is missing/invalid
 */
export function getCalledWorkflowRef(item: IItem): CalledWorkflowRef | null {
  const calledElement = (item.element as any)?.def?.calledElement;
  if (!calledElement || typeof calledElement !== 'string') return null;

  try {
    const { workflowId, version } = parseWorkflowName(calledElement);
    return { workflowId, version };
  } catch {
    // calledElement doesn't contain a version (no colon)
    return null;
  }
}

// ─── Recursion Protection ────────────────────────────────────────────────────

/**
 * Validate that starting a child workflow won't exceed recursion limits.
 *
 * @param instanceData - The parent execution's instance data
 * @param childWorkflowName - The name of the child workflow being called
 * @param elementId - The CallActivity element ID (for error messages)
 * @throws Error if recursion depth or same-workflow limit is exceeded
 */
export function validateRecursion(
  instanceData: Record<string, unknown>,
  childWorkflowName: string,
  elementId: string,
): void {
  const depth = (instanceData.$recursionDepth as number) || 0;
  const chain = (instanceData.$recursionChain as string[]) || [];

  // Check maximum depth
  if (depth >= MAX_RECURSION_DEPTH) {
    throw new Error(
      `CallActivity '${elementId}': Maximum recursion depth (${MAX_RECURSION_DEPTH}) exceeded. ` +
        `Call chain: ${chain.join(' -> ')}`,
    );
  }

  // Check same-workflow occurrences
  const occurrences = chain.filter((w) => w === childWorkflowName).length;
  if (occurrences >= MAX_SAME_WORKFLOW_OCCURRENCES) {
    throw new Error(
      `CallActivity '${elementId}': Workflow '${childWorkflowName}' called ` +
        `${occurrences} times in call chain. Possible infinite recursion. ` +
        `Chain: ${chain.join(' -> ')}`,
    );
  }
}

/**
 * Build recursion tracking metadata to inject into the child workflow's input.
 *
 * @param instanceData - The parent execution's instance data
 * @param childWorkflowName - The name of the child workflow being called
 * @returns Object with $recursionDepth and $recursionChain
 */
export function buildRecursionMetadata(
  instanceData: Record<string, unknown>,
  childWorkflowName: string,
): { $recursionDepth: number; $recursionChain: string[] } {
  const depth = (instanceData.$recursionDepth as number) || 0;
  const chain = (instanceData.$recursionChain as string[]) || [];

  return {
    $recursionDepth: depth + 1,
    $recursionChain: [...chain, childWorkflowName],
  };
}

// ─── Output Extraction ───────────────────────────────────────────────────────

/**
 * Extract the child workflow's output from its instance data.
 *
 * Strips internal metadata keys (prefixed with $) and returns only
 * user-facing data. If the child has task outputs, they are included.
 *
 * @param childData - The child execution's instance data
 * @returns The extracted output object
 */
export function extractChildOutput(
  childData: Record<string, unknown>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(childData)) {
    // Skip internal metadata keys
    if (key.startsWith('$')) continue;
    output[key] = value;
  }

  return output;
}
