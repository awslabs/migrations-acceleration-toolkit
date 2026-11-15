/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Formats a default migration display name from workflow name and start date.
 *
 * Pattern: "<workflow-name> - YYYY-MM-DD HH:mm"
 *
 * @param workflowName - The workflow name (falls back to workflowId)
 * @param startedAt - ISO date string of when the migration started
 */
export function formatDefaultMigrationName(
  workflowName: string,
  startedAt: string,
): string {
  const date = new Date(startedAt);
  const pad = (n: number) => n.toString().padStart(2, '0');
  const dateStr = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${workflowName} - ${dateStr}`;
}

/**
 * Returns the migration display name, using the explicit name if set,
 * or falling back to the default format "<workflow-name> - YYYY-MM-DD HH:mm".
 *
 * If neither workflowName nor startedAt are available, falls back to a truncated instanceId.
 */
export function getMigrationDisplayName(migration: {
  name?: string;
  instanceId: string;
  workflowName?: string;
  workflowId?: string;
  startedAt?: string;
}): string {
  if (migration.name) return migration.name;

  const workflowLabel =
    migration.workflowName || migration.workflowId || 'Migration';
  if (migration.startedAt) {
    return formatDefaultMigrationName(workflowLabel, migration.startedAt);
  }

  return migration.instanceId.slice(0, 8) + '...';
}
