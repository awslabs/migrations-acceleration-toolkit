/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { WorkflowVersionIdentifier } from '../schemas/workflow.js';

/**
 * Render a workflow name from workflowId and version.
 * Format: "{workflowId}:{version}" (e.g., "abc-123:1.0.0")
 */
export const renderWorkflowName = ({
  workflowId,
  version,
}: WorkflowVersionIdentifier): string => `${workflowId}:${version}`;

/**
 * Parse a workflow name into workflowId and version.
 *
 * @throws Error if name doesn't contain a colon (no version)
 */
export const parseWorkflowName = (
  workflowName: string,
): WorkflowVersionIdentifier => {
  // Split on the LAST colon to support workflowIds that contain colons
  // (e.g., "mat-core:sample:1.0.0" → workflowId="mat-core:sample", version="1.0.0")
  const lastColonIndex = workflowName.lastIndexOf(':');
  if (lastColonIndex === -1) {
    throw new Error(
      `Version is required. Name must be in format "{workflowId}:{version}", got: "${workflowName}"`,
    );
  }
  const workflowId = workflowName.substring(0, lastColonIndex);
  const version = workflowName.substring(lastColonIndex + 1);
  return { workflowId, version };
};
