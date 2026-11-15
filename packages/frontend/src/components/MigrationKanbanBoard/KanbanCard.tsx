/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * KanbanCard — Individual task card on the board.
 *
 * Compact plain-text layout. No KeyValuePairs — just stacked lines.
 * Task types collapsed into 3 categories: Automated, Manual, Workflow.
 */

import {
  Badge,
  Box,
  Icon,
  SpaceBetween,
  Spinner,
} from '@cloudscape-design/components';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLiveDuration } from '../../hooks/useLiveDuration';
import { formatTimestamp } from '../../utils/format-timestamp';
import { useTaskLabel } from '../../utils/useTaskLabel';
import type { BoardTask, CategoryKey } from './types';
import {
  TYPE_CATEGORY,
  TERMINAL_TASK_STATUSES,
  STATUS_STYLED_CARDS,
} from './types';

type CategoryIconName = 'settings' | 'user-profile';

const CATEGORY_ICON: Record<CategoryKey, CategoryIconName> = {
  automated: 'settings',
  manual: 'user-profile',
};

interface KanbanCardProps {
  task: BoardTask;
  isSelected?: boolean;
  isPredecessor?: boolean;
  isDimmed?: boolean;
  onMouseEnter?: (elementId: string, swimlaneId: string) => void;
  onMouseLeave?: () => void;
  onClick?: (token: string, elementId: string) => void;
}

export function KanbanCard({
  task,
  isSelected = false,
  isPredecessor = false,
  isDimmed = false,
  onMouseEnter,
  onMouseLeave,
  onClick,
}: KanbanCardProps) {
  const { t } = useTranslation('migrations');
  const taskLabel = useTaskLabel();
  // The engine's localised label where it supplies one, else the BPMN name.
  const label = taskLabel(task);
  const categoryKey = TYPE_CATEGORY[task.elementType] || 'manual';
  const categoryIcon = CATEGORY_ICON[categoryKey];
  const categoryLabel = t(`taskBoard.category.${categoryKey}`);

  const renderTitleIcon = () => {
    const wrap = (label: string, icon: ReactNode) => (
      <span className="kanban-card__title-icon" title={label}>
        {icon}
      </span>
    );
    switch (task.status) {
      case 'inProgress':
        return wrap(t('taskBoard.column.inProgress'), <Spinner />);
      case 'actionRequired':
        return wrap(
          t('taskBoard.column.actionRequired'),
          <Icon name="status-info" variant="warning" />,
        );
      case 'failed':
        return wrap(
          t('taskBoard.column.failed'),
          <Icon name="status-warning" variant="error" />,
        );
      default:
        return wrap(categoryLabel, <Icon name={categoryIcon} />);
    }
  };

  const classNames = ['kanban-card'];
  if (isSelected) classNames.push('kanban-card--selected');
  if (isPredecessor) classNames.push('kanban-card--predecessor');
  if (isDimmed) classNames.push('kanban-card--dimmed');
  if (task.token) classNames.push('kanban-card--clickable');
  if (!isSelected && STATUS_STYLED_CARDS.has(task.status)) {
    classNames.push(`kanban-card--status-${task.status}`);
  }

  const isTerminal = TERMINAL_TASK_STATUSES.has(task.status);

  // Live-updating duration (ticks every second while in-progress)
  const duration = useLiveDuration(task.startedAt, task.finishedAt);

  const timestamp = isTerminal
    ? formatTimestamp(task.finishedAt)
    : formatTimestamp(task.startedAt);
  const timestampPrefix = isTerminal
    ? t('taskBoard.card.finished')
    : t('taskBoard.card.started');

  return (
    <div
      className={classNames.join(' ')}
      onMouseEnter={() => onMouseEnter?.(task.elementId, task.swimlaneId)}
      onMouseLeave={onMouseLeave}
      onClick={() => task.token && onClick?.(task.token, task.id)}
      role={task.token ? 'button' : undefined}
      tabIndex={task.token ? 0 : undefined}
      onKeyDown={(e) => {
        if (task.token && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick?.(task.token, task.id);
        }
      }}
      title={label}
    >
      <SpaceBetween size="xs">
        {/* Type icon + task name (inline so name wraps naturally) */}
        <Box fontWeight="bold" fontSize="body-s">
          {renderTitleIcon()}
          {label}
        </Box>
        {/* Loop + iterations + conditional + nested workflow + duration */}
        <SpaceBetween direction="horizontal" size="xs">
          {task.isLoop && (
            <span title={t('taskBoard.card.loopTooltip')}>
              <Icon name="refresh" />
            </span>
          )}
          {task.iterationCount && (
            <Box fontWeight="bold" fontSize="body-s">
              ×{task.iterationCount}
            </Box>
          )}
          {task.parentWorkflowName && (
            <Badge color="grey">{task.parentWorkflowName}</Badge>
          )}
          {task.isConditional && (
            <Badge color="grey">{t('taskBoard.card.conditionalBadge')}</Badge>
          )}
          {task.entityCount !== undefined && (
            <Badge color={task.entityScopeLabel ? 'blue' : 'grey'}>
              {task.entityScopeLabel
                ? t('taskBoard.card.entityScopeBadge', {
                    scope: task.entityScopeLabel,
                    count: task.entityCount,
                  })
                : t('taskBoard.card.entityCountBadge', {
                    count: task.entityCount,
                  })}
            </Badge>
          )}
          {duration && (
            <span>
              <Icon
                name="status-pending"
                aria-label={t('execution.duration')}
              />{' '}
              {duration}
            </span>
          )}
        </SpaceBetween>

        {/* Timestamp */}
        {timestamp && (
          <Box color="text-body-secondary" fontSize="body-s">
            {timestampPrefix} {timestamp}
          </Box>
        )}
      </SpaceBetween>

      {/* Dependency indicator */}
      {isPredecessor && (
        <div
          className="kanban-card__dep-indicator kanban-card__dep-indicator--predecessor"
          title={t('taskBoard.card.predecessorTooltip')}
        >
          {t('taskBoard.card.predecessorIndicator')}
        </div>
      )}
    </div>
  );
}
