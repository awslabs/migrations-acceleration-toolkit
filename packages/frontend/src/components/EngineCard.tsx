/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Badge,
  Box,
  Button,
  ButtonDropdown,
  ButtonDropdownProps,
  Container,
  ProgressBar,
  SpaceBetween,
  StatusIndicator,
} from '@cloudscape-design/components';

import { EngineStatusIndicator } from './Engines/EngineStatusIndicator';
import { useTranslation } from 'react-i18next';
import { useCanCall } from '../hooks/useCanCall';

type EngineStatus = 'ready' | 'updating' | 'stopped' | 'error';

export interface EngineProgressInfo {
  eventType: string;
  percentage: number;
  message: string;
  isComplete: boolean;
  isFailed: boolean;
  hasError: boolean;
  errorMessage: string | null;
  totalTasks: number;
}

/** A selectable version of a discovered engine image */
export interface EngineImageVersion {
  tag: string;
  version: string;
  dockerImageName: string;
}

interface EngineCardProps {
  // Common properties
  name: string;
  description?: string;
  dockerImageName: string;
  version: string;

  // Discriminated union for engine state
  state:
    | {
        type: 'discovered';
        /** Selectable versions, newest first (defaults to the first/latest) */
        versions: EngineImageVersion[];
      }
    | {
        type: 'registered';
        id: string;
        status: EngineStatus;
        createdAt: string;
        /** The newer version to upgrade to; absent when already up to date */
        upgrade?: EngineImageVersion;
      };

  // Actions
  onStart?: (dockerImageName: string, version: string) => void;
  onNavigate?: (engineId: string) => void;
  onAction?: (action: string, engineId: string) => void;
  onUpgrade?: (engineId: string, version: EngineImageVersion) => void;
  isStarting?: boolean;
  error?: string; // Error message to display on the card
  progress?: EngineProgressInfo; // Progress info for in-flight operations
}

export function EngineCard(props: EngineCardProps) {
  const { t } = useTranslation('engines');
  // Design §9: an action a user may not perform is **disabled**, not absent — a
  // greyed-out Stop explains the boundary where a missing Stop just looks broken.
  // Cosmetic either way: each mutation is gated by its own permission server-side.
  //
  // Asked by call rather than by permission name, so these cannot drift from the policy
  // table (see useCanCall).
  const canCall = useCanCall();
  const canStart = canCall('engines.startEngine');
  const canStop = canCall('engines.stopEngine');
  const canReload = canCall('engines.reloadEngine');
  const canChangeVersion = canCall('engines.changeEngineVersion');
  const canDelete = canCall('engines.deleteEngine');
  // Deploying a discovered engine registers it and then starts it, so it needs both.
  const canDeploy = canCall('engines.registerEngine') && canStart;

  const {
    name,
    description,
    dockerImageName,
    version,
    state,
    onStart,
    onNavigate,
    onAction,
    onUpgrade,
    isStarting,
    error,
    progress,
  } = props;

  const isDiscovered = state.type === 'discovered';
  const isRegistered = state.type === 'registered';
  const isUpdating = isRegistered && state.status === 'updating';
  const hasActiveProgress =
    !!progress && !progress.isComplete && !progress.isFailed;
  const actionsDisabled = isUpdating || hasActiveProgress;

  // Action dropdown items for registered engines. Only actions that apply to
  // the engine's current state are offered: a running engine can be reloaded or
  // stopped, one that isn't running can be started or deleted. Offering the
  // rest would either fail or need an implicit stop/start the user didn't ask
  // for.
  const getActionItems = (): ButtonDropdownProps.ItemGroup[] => {
    if (!isRegistered) return [];

    const isRunning = state.status === 'ready';
    const items: ButtonDropdownProps.Item[] = [];

    if (isRunning) {
      items.push({
        id: 'reload',
        text: t('common:actions.reload'),
        disabled: actionsDisabled || !canReload,
      });
      items.push({
        id: 'stop',
        text: t('common:actions.stop'),
        disabled: actionsDisabled || !canStop,
      });
    } else {
      items.push({
        id: 'start',
        text: t('common:actions.start'),
        disabled: actionsDisabled || !canStart,
      });
    }

    // Only offered when a newer version actually exists — an up-to-date engine
    // shows no upgrade action. Reload re-pulls the currently pinned tag, so this
    // is the only way to move a registered engine forward in place.
    if (state.upgrade && onUpgrade) {
      items.push({
        id: 'upgrade',
        text: t('card.upgradeToLatest'),
        description: state.upgrade.version,
        disabled: actionsDisabled || !canChangeVersion,
      });
    }

    if (!isRunning) {
      items.push({
        id: 'delete',
        text: t('common:actions.delete'),
        disabled: actionsDisabled || !canDelete,
      });
    }

    return [{ items }];
  };

  const handleCardClick = () => {
    if (isRegistered && onNavigate) {
      onNavigate(state.id);
    }
  };

  const handleActionClick = (detail: ButtonDropdownProps.ItemClickDetails) => {
    if (!isRegistered) return;

    if (detail.id === 'upgrade') {
      if (state.upgrade) onUpgrade?.(state.id, state.upgrade);
      return;
    }

    onAction?.(detail.id, state.id);
  };

  return (
    <Container
      fitHeight
      data-testid={`engine-card-${isDiscovered ? 'discovered' : 'registered'}`}
    >
      <SpaceBetween size="m">
        {/* Header: the engine name */}
        <Box variant="h3">
          {isRegistered ? (
            <span
              onClick={handleCardClick}
              style={{ cursor: 'pointer' }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') handleCardClick();
              }}
            >
              {name}
            </span>
          ) : (
            name
          )}
        </Box>

        {/* Description */}
        {description && (
          <Box variant="p" color="text-body-secondary">
            {description}
          </Box>
        )}

        {/* Version, docker image and status, in that order */}
        <Box variant="small">
          <SpaceBetween size="xxs">
            <Box>
              <strong>{t('card.version')}</strong> {version}
            </Box>
            <Box>
              <strong>{t('card.dockerImage')}</strong> {dockerImageName}
            </Box>
            <Box>
              <strong>{t('card.status')}</strong>{' '}
              {isRegistered ? (
                <EngineStatusIndicator status={state.status} />
              ) : (
                <Badge color="blue">{t('common:status.available')}</Badge>
              )}
            </Box>
          </SpaceBetween>
        </Box>

        {/* Error message */}
        {error && (
          <Alert type="error" header={t('common:status.error')}>
            {error}
          </Alert>
        )}

        {/* Progress bar for in-flight operations */}
        {progress && !progress.isComplete && (
          <SpaceBetween size="xs">
            <StatusIndicator type={progress.isFailed ? 'error' : 'in-progress'}>
              {progress.message}
            </StatusIndicator>
            {!progress.isFailed && (
              <ProgressBar
                value={progress.percentage}
                status="in-progress"
                additionalInfo={
                  progress.totalTasks > 0
                    ? t('detail.tasksDiscovered', {
                        count: progress.totalTasks,
                      })
                    : undefined
                }
              />
            )}
            {progress.hasError && progress.errorMessage && (
              <Box color="text-status-error">{progress.errorMessage}</Box>
            )}
          </SpaceBetween>
        )}

        {/* Action buttons */}
        <Box>
          {isDiscovered &&
            (() => {
              // Default selection is the first (latest) version; the dropdown
              // lets the user pin an older version. With a single version we
              // render a plain button instead of an empty dropdown.
              const versions = state.versions;
              const defaultVersion = versions[0];
              const startVersion = (v: EngineImageVersion) =>
                onStart?.(v.dockerImageName, v.version);

              if (!defaultVersion) {
                // Fallback: no version metadata, start with the card defaults.
                return (
                  <Button
                    onClick={() => onStart?.(dockerImageName, version)}
                    loading={isStarting}
                    disabled={isStarting || !canDeploy}
                    fullWidth
                  >
                    {isStarting ? t('card.starting') : t('card.startEngine')}
                  </Button>
                );
              }

              const olderVersions = versions.slice(1);

              if (olderVersions.length === 0) {
                return (
                  <Button
                    onClick={() => startVersion(defaultVersion)}
                    loading={isStarting}
                    disabled={isStarting || !canDeploy}
                    fullWidth
                  >
                    {isStarting ? t('card.starting') : t('card.startEngine')}
                  </Button>
                );
              }

              return (
                <ButtonDropdown
                  fullWidth
                  expandToViewport
                  loading={isStarting}
                  disabled={isStarting || !canDeploy}
                  ariaLabel={t('card.startVersion')}
                  mainAction={{
                    text: isStarting
                      ? t('card.starting')
                      : t('card.startEngine'),
                    onClick: () => startVersion(defaultVersion),
                  }}
                  items={versions.map((v) => ({
                    id: v.dockerImageName,
                    text:
                      v === defaultVersion
                        ? t('card.versionLatest', { version: v.version })
                        : v.version,
                  }))}
                  onItemClick={({ detail }) => {
                    const selected = versions.find(
                      (v) => v.dockerImageName === detail.id,
                    );
                    if (selected) startVersion(selected);
                  }}
                />
              );
            })()}
          {isRegistered && (
            <SpaceBetween size="xs" direction="horizontal">
              <Button onClick={handleCardClick}>{t('card.viewDetails')}</Button>
              <ButtonDropdown
                items={getActionItems()}
                onItemClick={({ detail }) => handleActionClick(detail)}
              >
                {t('common:actions.actions')}
              </ButtonDropdown>
            </SpaceBetween>
          )}
        </Box>
      </SpaceBetween>
    </Container>
  );
}
