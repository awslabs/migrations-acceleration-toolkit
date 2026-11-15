/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Badge, StatusIndicator } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

/**
 * How a task status reads, in the two shapes the app renders it in: a badge in
 * task tables, an indicator wherever a single task's status is stated. Both come
 * off one map so a status never means one thing in a table and another on a
 * page.
 *
 * Statuses are widened to `string` so callers can pass one straight from the
 * tasks API without narrowing it first; anything unrecognised falls through to
 * the raw value.
 */
const TASK_STATUS_PRESENTATION = {
  started: {
    labelKey: 'common:status.started',
    badgeColor: 'blue',
    indicatorType: 'in-progress',
  },
  completed: {
    labelKey: 'common:status.completed',
    badgeColor: 'green',
    indicatorType: 'success',
  },
  failed: {
    labelKey: 'common:status.failed',
    badgeColor: 'red',
    indicatorType: 'error',
  },
} as const satisfies Record<
  string,
  {
    labelKey: string;
    badgeColor: 'blue' | 'green' | 'red';
    indicatorType: 'in-progress' | 'success' | 'error';
  }
>;

const presentationOf = (status: string) =>
  TASK_STATUS_PRESENTATION[status as keyof typeof TASK_STATUS_PRESENTATION];

/** A task's status as a coloured badge, for a row in a task table. */
export function TaskStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const presentation = presentationOf(status);

  if (!presentation) return <Badge>{status}</Badge>;
  return (
    <Badge color={presentation.badgeColor}>{t(presentation.labelKey)}</Badge>
  );
}

/** A task's status as a status indicator, for stating one task's status. */
export function TaskStatusIndicator({ status }: { status: string }) {
  const { t } = useTranslation();
  const presentation = presentationOf(status);

  if (!presentation)
    return <StatusIndicator type="info">{status}</StatusIndicator>;
  return (
    <StatusIndicator type={presentation.indicatorType}>
      {t(presentation.labelKey)}
    </StatusIndicator>
  );
}
