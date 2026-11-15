/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';

/**
 * A role's permissions, as a table cell.
 *
 * Joined with commas — which is how this started — a role's permissions are one unbroken
 * line, and a table sizes a column to its content: the widest role pushed the column past
 * the width of the window and squeezed every other column out of it. Permission keys are
 * also the kind of text that is read by scanning for a prefix (`migration:`, `mat-database:`),
 * which a wall of commas defeats.
 *
 * So each permission is its own badge and the badges wrap. The column is given a width by
 * its caller, and this fills it a few permissions to a line — compact for a role with three,
 * still readable for one with thirty.
 */
export default function PermissionList({
  permissions,
  empty = '—',
}: {
  readonly permissions: readonly string[];
  /** What to show when the role grants nothing. */
  readonly empty?: string;
}) {
  if (permissions.length === 0) {
    return <Box color="text-status-inactive">{empty}</Box>;
  }

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '4px',
        // Wrapping is only wrapping if the long keys are allowed to break; without this a
        // single `platform:migration.viewAll` can still set the column's minimum width.
        overflowWrap: 'anywhere',
      }}
    >
      {[...permissions].sort().map((permission) => (
        <Badge key={permission}>{permission}</Badge>
      ))}
    </div>
  );
}
