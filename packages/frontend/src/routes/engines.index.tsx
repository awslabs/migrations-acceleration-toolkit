/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  ExpandableSection,
  Grid,
  Header,
  Pagination,
  PropertyFilter,
  PropertyFilterProps,
  SpaceBetween,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../components/RequirePermission';
import { useCanCall } from '../hooks/useCanCall';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { EngineCard, EngineProgressInfo } from '../components/EngineCard';
import { TRPCClientError } from '@trpc/client';
import {
  EngineCardData,
  mergeEngineData,
  parseImageRepo,
} from '../utils/merge-engine-data';
import { useBackend, useBackendClient } from '../hooks/useBackend';
import { matchesFilterOperator } from '../utils/filter-match';
import { useTranslation } from 'react-i18next';

interface EngineCardGridProps {
  items: EngineCardData[];
  startingEngineIds: Set<string>;
  engineProgress: Map<string, EngineProgressInfo>;
  onStartEngine: (dockerImageName: string, version: string) => void;
  onNavigate: (engineId: string) => void;
  onAction: (action: string, engineId: string) => void;
  onUpgrade: (
    engineId: string,
    version: { dockerImageName: string; version: string },
  ) => void;
}

export function EngineCardGrid({
  items,
  startingEngineIds,
  engineProgress,
  onStartEngine,
  onNavigate,
  onAction,
  onUpgrade,
}: EngineCardGridProps) {
  return (
    <Grid
      gridDefinition={items.map(() => ({
        colspan: { default: 12, xs: 12, s: 6, m: 4 },
      }))}
    >
      {items.map((item) => {
        const isStarting =
          item.type === 'discovered' &&
          startingEngineIds.has(parseImageRepo(item.dockerImageName));

        return (
          <EngineCard
            key={item.type === 'registered' ? item.id : item.dockerImageName}
            name={item.name}
            description={item.description}
            dockerImageName={item.dockerImageName}
            version={item.version}
            state={
              item.type === 'registered'
                ? {
                    type: 'registered',
                    id: item.id,
                    status: item.status,
                    createdAt: item.createdAt,
                    upgrade: item.upgrade,
                  }
                : { type: 'discovered', versions: item.versions }
            }
            onStart={item.type === 'discovered' ? onStartEngine : undefined}
            onNavigate={onNavigate}
            onAction={onAction}
            onUpgrade={onUpgrade}
            isStarting={isStarting}
            progress={
              item.type === 'registered'
                ? engineProgress.get(item.id)
                : undefined
            }
          />
        );
      })}
    </Grid>
  );
}

export const Route = createFileRoute('/engines/')({
  component: GuardedRouteComponent,
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:engine.view">
      <RouteComponent />
    </RequirePermission>
  );
}

// Progress event types matching backend schema
type EngineProgressEventType =
  | 'pulling'
  | 'pulled'
  | 'deploying'
  | 'running'
  | 'pull_failed'
  | 'deploy_failed'
  | 'stopping'
  | 'stopped'
  | 'waiting_for_engine'
  | 'engine_ready'
  | 'discovering_tasks'
  | 'tasks_registered'
  | 'discovery_failed'
  | 'deleting'
  | 'deleted'
  | 'ready'
  | 'error';

interface EngineProgressState {
  eventType: EngineProgressEventType;
  message: string | null;
  totalTasks: number;
  hasError: boolean;
  errorMessage: string | null;
}

const PROGRESS_PERCENTAGES: Record<string, number> = {
  pulling: 20,
  pulled: 40,
  deploying: 50,
  running: 60,
  waiting_for_engine: 65,
  engine_ready: 70,
  discovering_tasks: 80,
  tasks_registered: 95,
  ready: 100,
  stopping: 50,
  stopped: 100,
  deleting: 50,
  deleted: 100,
};

const COMPLETE_EVENTS = new Set(['ready', 'stopped', 'deleted']);
const FAILED_EVENTS = new Set([
  'pull_failed',
  'deploy_failed',
  'discovery_failed',
  'error',
]);

function RouteComponent() {
  const { t } = useTranslation('engines');
  const pageSize = 12; // Show 12 cards per page (4 rows of 3 on desktop)
  const nav = useNavigate();
  const canCall = useCanCall();
  const canRegister = canCall('engines.registerEngine');
  const api = useBackend();
  const client = useBackendClient();
  const queryClient = useQueryClient();

  // State for tracking which engines are being started (supports concurrent registrations)
  const [startingEngineIds, setStartingEngineIds] = useState<Set<string>>(
    new Set(),
  );
  const [registrationError, setRegistrationError] = useState<{
    message: string;
    dockerImageName?: string;
    version?: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Progress tracking state for engine operations
  const [engineProgressMap, setEngineProgressMap] = useState<
    Map<string, EngineProgressState>
  >(new Map());

  const getProgressMessage = useCallback(
    (state: EngineProgressState): string => {
      if (state.message) return state.message;
      const key: Record<string, string> = {
        pulling: 'progress.pulling',
        pulled: 'progress.pulled',
        deploying: 'progress.deploying',
        running: 'progress.running',
        waiting_for_engine: 'progress.waitingForEngine',
        engine_ready: 'progress.engineReady',
        discovering_tasks: 'progress.discoveringTasks',
        tasks_registered: 'progress.tasksRegistered',
        ready: 'progress.ready',
        stopping: 'progress.stopping',
        stopped: 'progress.stopped',
        deleting: 'progress.deleting',
        deleted: 'progress.deleted',
        pull_failed: 'progress.pullFailed',
        deploy_failed: 'progress.deployFailed',
        discovery_failed: 'progress.discoveryFailed',
        error: 'progress.error',
      };
      return t(
        key[state.eventType] ?? 'progress.initializing',
        state.eventType === 'tasks_registered'
          ? { count: state.totalTasks }
          : undefined,
      );
    },
    [t],
  );

  // Derive EngineProgressInfo map for cards
  const engineProgress = useMemo(() => {
    const result = new Map<string, EngineProgressInfo>();
    for (const [engineId, state] of engineProgressMap) {
      result.set(engineId, {
        eventType: state.eventType,
        percentage: PROGRESS_PERCENTAGES[state.eventType] ?? 0,
        message: getProgressMessage(state),
        isComplete: COMPLETE_EVENTS.has(state.eventType),
        isFailed: FAILED_EVENTS.has(state.eventType),
        hasError: state.hasError,
        errorMessage: state.errorMessage,
        totalTasks: state.totalTasks,
      });
    }
    return result;
  }, [engineProgressMap, getProgressMessage]);

  // Initialize progress for an engine when an action is triggered
  const initializeProgress = useCallback(
    (engineId: string, initialEventType: EngineProgressEventType) => {
      setEngineProgressMap((prev) => {
        const next = new Map(prev);
        next.set(engineId, {
          eventType: initialEventType,
          message: null,
          totalTasks: 0,
          hasError: false,
          errorMessage: null,
        });
        return next;
      });
    },
    [],
  );

  // Subscribe to engine progress events for all engines
  useEffect(() => {
    const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();

    const scheduleClearProgress = (engineId: string, delayMs: number) => {
      const id = setTimeout(() => {
        pendingTimeouts.delete(id);
        setEngineProgressMap((prev) => {
          const next = new Map(prev);
          next.delete(engineId);
          return next;
        });
      }, delayMs);
      pendingTimeouts.add(id);
    };

    const subscription = client.engines.onEngineProgress.subscribe(
      {},
      {
        onData: (event) => {
          const eventType = event.eventType as EngineProgressEventType;

          setEngineProgressMap((prev) => {
            // Only update if we're tracking this engine (action was initiated from this page)
            if (!prev.has(event.engineId)) return prev;

            const next = new Map(prev);
            const current = next.get(event.engineId)!;
            next.set(event.engineId, {
              ...current,
              eventType,
              message: event.message ?? current.message,
              totalTasks:
                event.totalTasks !== undefined
                  ? event.totalTasks
                  : current.totalTasks,
              hasError: event.error ? true : current.hasError,
              errorMessage: event.error ?? current.errorMessage,
            });
            return next;
          });

          // On completion, refresh queries and clear progress after a short delay
          if (COMPLETE_EVENTS.has(eventType)) {
            queryClient.invalidateQueries({
              queryKey: api.engines.listEngines.queryKey(),
            });
            // Clear progress after a brief moment so the user sees 100%
            scheduleClearProgress(event.engineId, 1500);
          }

          // On failure, refresh queries and clear progress after a longer delay
          if (FAILED_EVENTS.has(eventType)) {
            queryClient.invalidateQueries({
              queryKey: api.engines.listEngines.queryKey(),
            });
            scheduleClearProgress(event.engineId, 8000);
          }
        },
        onError: (err) => {
          console.error('Engine progress subscription error:', err);
        },
      },
    );

    return () => {
      subscription.unsubscribe();
      for (const id of pendingTimeouts) {
        clearTimeout(id);
      }
    };
  }, [client.engines.onEngineProgress, api.engines.listEngines, queryClient]);

  // Register engine mutation
  const registerMutation = useMutation({
    ...api.engines.registerEngine.mutationOptions(),
    onSuccess: (result, variables) => {
      // Navigate to the engine detail page on success
      nav({ to: '/engines/$engineId', params: { engineId: result.engineId } });

      // Remove from starting set
      setStartingEngineIds((prev) => {
        const next = new Set(prev);
        next.delete(parseImageRepo(variables.dockerImageName));
        return next;
      });

      setRegistrationError(null);
    },
    onError: (error, variables) => {
      // Remove from starting set
      setStartingEngineIds((prev) => {
        const next = new Set(prev);
        next.delete(parseImageRepo(variables.dockerImageName));
        return next;
      });

      // Handle registration errors with specific messages
      let errorMessage = 'An unexpected error occurred. Please try again.';

      if (error instanceof TRPCClientError) {
        const errorCode = error.data?.code;
        const errorMsg = error.message;

        if (errorCode === 'CONFLICT') {
          errorMessage = `Engine already registered: ${errorMsg}`;
        } else if (
          errorMsg.includes('pull') ||
          errorMsg.includes('image not found')
        ) {
          errorMessage = `Failed to pull Docker image. Please ensure the image exists and is accessible.`;
        } else if (
          errorMsg.includes('network') ||
          errorMsg.includes('ECONNREFUSED') ||
          errorMsg.includes('ETIMEDOUT')
        ) {
          errorMessage = `Network error: Unable to connect to Docker daemon or registry. Please check your connection.`;
        } else if (
          errorMsg.includes('permission') ||
          errorMsg.includes('denied')
        ) {
          errorMessage = `Permission denied: Unable to access Docker daemon. Please check Docker permissions.`;
        } else {
          errorMessage = errorMsg || errorMessage;
        }
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      setRegistrationError({
        message: errorMessage,
        dockerImageName: variables.dockerImageName,
        version: variables.version,
      });
    },
  });

  // Clear progress for an engine (used on mutation error to avoid stuck progress)
  const clearProgress = useCallback((engineId: string) => {
    setEngineProgressMap((prev) => {
      const next = new Map(prev);
      next.delete(engineId);
      return next;
    });
  }, []);

  // Engine action mutations
  const startMutation = useMutation({
    ...api.engines.startEngine.mutationOptions(),
    onSuccess: () => {
      // Invalidate queries to refresh engine list
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      setActionError(null);
    },
    onError: (error, variables) => {
      clearProgress(variables.engineId);
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'Failed to start engine. Please try again.';
      setActionError(errorMsg);
    },
  });

  const stopMutation = useMutation({
    ...api.engines.stopEngine.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      setActionError(null);
    },
    onError: (error, variables) => {
      clearProgress(variables.engineId);
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'Failed to stop engine. Please try again.';
      setActionError(errorMsg);
    },
  });

  const reloadMutation = useMutation({
    ...api.engines.reloadEngine.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      setActionError(null);
    },
    onError: (error, variables) => {
      clearProgress(variables.engineId);
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'Failed to reload engine. Please try again.';
      setActionError(errorMsg);
    },
  });

  const upgradeMutation = useMutation({
    ...api.engines.changeEngineVersion.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      setActionError(null);
    },
    onError: (error, variables) => {
      clearProgress(variables.engineId);
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'Failed to upgrade engine. Please try again.';
      setActionError(errorMsg);
    },
  });

  const deleteMutation = useMutation({
    ...api.engines.deleteEngine.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      setActionError(null);
    },
    onError: (error, variables) => {
      clearProgress(variables.engineId);
      const errorMsg =
        error instanceof Error
          ? error.message
          : 'Failed to delete engine. Please try again.';
      setActionError(errorMsg);
    },
  });

  // Fetch discovered Docker images with 30-second auto-refresh
  const { data: imagesData, isLoading: isLoadingImages } = useQuery({
    ...api.dockerImages.list.queryOptions(),
    refetchInterval: 30000,
  });

  // Fetch registered engines with 30-second auto-refresh
  const { data: enginesData, isLoading: isLoadingEngines } = useQuery({
    ...api.engines.listEngines.queryOptions(),
    refetchInterval: 30000,
  });

  const [query, setQuery] = useState<PropertyFilterProps.Query>({
    tokens: [],
    operation: 'and',
  });
  const [currentPageIndex, setCurrentPageIndex] = useState(1);

  // Merge discovered images and registered engines
  const mergedData = useMemo(() => {
    const images = imagesData?.images ?? [];
    const engines = enginesData?.engines ?? [];
    return mergeEngineData(images, engines);
  }, [imagesData, enginesData]);

  // Filtering properties - same as table view
  const filteringProperties: PropertyFilterProps.FilteringProperty[] = [
    {
      key: 'name',
      propertyLabel: t('filter.name'),
      groupValuesLabel: t('filter.nameValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'description',
      propertyLabel: t('filter.description'),
      groupValuesLabel: t('filter.descriptionValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'version',
      propertyLabel: t('filter.version'),
      groupValuesLabel: t('filter.versionValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'dockerImageName',
      propertyLabel: t('filter.dockerImage'),
      groupValuesLabel: t('filter.dockerImageValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'status',
      propertyLabel: t('filter.status'),
      groupValuesLabel: t('filter.statusValues'),
      operators: [':', '!:', '=', '!='],
    },
  ];

  // Apply filtering logic
  const filteredItems = useMemo(() => {
    if (!query.tokens || query.tokens.length === 0) return mergedData;

    return mergedData.filter((item) => {
      return (query.tokens ?? []).every((token) => {
        const { propertyKey, operator, value } = token;

        let itemValue: string | undefined;
        switch (propertyKey) {
          case 'name':
            itemValue = item.name;
            break;
          case 'description':
            itemValue = item.description || '';
            break;
          case 'version':
            itemValue = item.version;
            break;
          case 'dockerImageName':
            itemValue = item.dockerImageName;
            break;
          case 'status':
            itemValue = item.type === 'registered' ? item.status : 'available';
            break;
          default: {
            // Free text search across all fields
            const searchText = value.toLowerCase();
            const status =
              item.type === 'registered' ? item.status : 'available';
            return (
              item.name.toLowerCase().includes(searchText) ||
              item.description?.toLowerCase().includes(searchText) ||
              item.dockerImageName.toLowerCase().includes(searchText) ||
              item.version.toLowerCase().includes(searchText) ||
              status.toLowerCase().includes(searchText)
            );
          }
        }

        return matchesFilterOperator(itemValue || '', operator, value);
      });
    });
  }, [mergedData, query]);

  // Apply pagination
  const paginatedItems = useMemo(() => {
    const startIndex = (currentPageIndex - 1) * pageSize;
    return filteredItems.slice(startIndex, startIndex + pageSize);
  }, [currentPageIndex, filteredItems]);

  const totalPages = Math.ceil(filteredItems.length / pageSize);

  // Split paginated items into running and not running
  const runningItems = useMemo(
    () =>
      paginatedItems.filter(
        (item) => item.type === 'registered' && item.status === 'ready',
      ),
    [paginatedItems],
  );

  const notRunningItems = useMemo(
    () =>
      paginatedItems.filter(
        (item) =>
          item.type === 'discovered' ||
          (item.type === 'registered' && item.status !== 'ready'),
      ),
    [paginatedItems],
  );

  // Handle starting a discovered engine
  const handleStartEngine = (dockerImageName: string, version: string) => {
    // Clear any previous errors
    setRegistrationError(null);

    // Track by repository (tag stripped) so the card shows loading regardless
    // of which version the user picked from the dropdown.
    setStartingEngineIds((prev) =>
      new Set(prev).add(parseImageRepo(dockerImageName)),
    );

    // Call the registerEngine mutation
    registerMutation.mutate({
      dockerImageName,
      version,
    });
  };

  // Handle retry for failed registration
  const handleRetryRegistration = () => {
    if (registrationError?.dockerImageName && registrationError?.version) {
      handleStartEngine(
        registrationError.dockerImageName,
        registrationError.version,
      );
    }
  };

  // Handle navigation to engine detail page
  const handleNavigate = (engineId: string) => {
    nav({ to: '/engines/$engineId', params: { engineId } });
  };

  // Handle engine actions (start, stop, reload, delete)
  const handleEngineAction = (action: string, engineId: string) => {
    // Clear any previous action errors
    setActionError(null);

    switch (action) {
      case 'start':
        initializeProgress(engineId, 'deploying');
        startMutation.mutate({ engineId });
        break;
      case 'stop':
        initializeProgress(engineId, 'stopping');
        stopMutation.mutate({ engineId });
        break;
      case 'reload':
        initializeProgress(engineId, 'pulling');
        reloadMutation.mutate({ engineId });
        break;
      case 'delete':
        initializeProgress(engineId, 'deleting');
        deleteMutation.mutate({ engineId });
        break;
      default:
        console.warn(`Unknown action: ${action}`);
    }
  };

  // Upgrade a registered engine to the newest available version of its image
  const handleUpgrade = (
    engineId: string,
    version: { dockerImageName: string; version: string },
  ) => {
    setActionError(null);
    initializeProgress(engineId, 'pulling');
    upgradeMutation.mutate({
      engineId,
      dockerImageName: version.dockerImageName,
      version: version.version,
    });
  };

  const isLoading = isLoadingImages || isLoadingEngines;
  const totalCount = enginesData?.engines.length ?? 0;
  const hasNoEngines = !isLoading && mergedData.length === 0;
  const hasNoResults =
    !isLoading && filteredItems.length === 0 && mergedData.length > 0;

  return (
    <SpaceBetween size="l">
      <Header
        variant="awsui-h1-sticky"
        actions={
          <Button
            variant="primary"
            // Disabled rather than hidden (design §9): registering needs
            // platform:engine.register, which the endpoint checks anyway.
            disabled={!canRegister}
            onClick={() => nav({ to: '/engines/register' })}
          >
            {t('list.registerNew')}
          </Button>
        }
      >
        {t('list.title', { count: totalCount })}
      </Header>

      {/* Error alert for registration failures */}
      {registrationError && (
        <Alert
          type="error"
          dismissible
          onDismiss={() => setRegistrationError(null)}
          header={t('list.failedToStart')}
          action={
            registrationError.dockerImageName && registrationError.version ? (
              <Button onClick={handleRetryRegistration}>
                {t('common:actions.retry')}
              </Button>
            ) : undefined
          }
        >
          {registrationError.message}
        </Alert>
      )}

      {/* Error alert for engine action failures */}
      {actionError && (
        <Alert
          type="error"
          dismissible
          onDismiss={() => setActionError(null)}
          header={t('list.actionFailed')}
        >
          {actionError}
        </Alert>
      )}

      <PropertyFilter
        query={query}
        onChange={({ detail }) => {
          setQuery(detail);
          setCurrentPageIndex(1);
        }}
        filteringProperties={filteringProperties}
        filteringPlaceholder={t('list.searchPlaceholder')}
        filteringAriaLabel={t('list.filterAriaLabel')}
        countText={t('common:filter.match', { count: filteredItems.length })}
      />

      {/* Empty state - no engines at all */}
      {hasNoEngines && (
        <Box textAlign="center" padding={{ vertical: 'xxl' }}>
          <SpaceBetween size="m">
            <Box variant="h2">{t('list.noEngines')}</Box>
            <Box variant="p" color="text-body-secondary">
              {t('list.noEnginesDescription')}
            </Box>
            <Button
              variant="primary"
              disabled={!canRegister}
              onClick={() => nav({ to: '/engines/register' })}
            >
              {t('list.registerNew')}
            </Button>
          </SpaceBetween>
        </Box>
      )}

      {/* No results state - filters returned empty */}
      {hasNoResults && (
        <Box textAlign="center" padding={{ vertical: 'xxl' }}>
          <SpaceBetween size="m">
            <Box variant="h2">{t('list.noResults')}</Box>
            <Box variant="p" color="text-body-secondary">
              {t('list.noResultsDescription')}
            </Box>
          </SpaceBetween>
        </Box>
      )}

      {/* Card grid - responsive: 1 column mobile, 2 columns tablet, 3 columns desktop */}
      {!hasNoEngines && !hasNoResults && (
        <SpaceBetween size="l">
          {runningItems.length > 0 && (
            <ExpandableSection
              headerText={t('list.runningEngines')}
              defaultExpanded
            >
              <EngineCardGrid
                items={runningItems}
                startingEngineIds={startingEngineIds}
                engineProgress={engineProgress}
                onStartEngine={handleStartEngine}
                onNavigate={handleNavigate}
                onAction={handleEngineAction}
                onUpgrade={handleUpgrade}
              />
            </ExpandableSection>
          )}
          {notRunningItems.length > 0 && (
            <ExpandableSection
              headerText={t('list.notRunningEngines')}
              defaultExpanded
            >
              <EngineCardGrid
                items={notRunningItems}
                startingEngineIds={startingEngineIds}
                engineProgress={engineProgress}
                onStartEngine={handleStartEngine}
                onNavigate={handleNavigate}
                onAction={handleEngineAction}
                onUpgrade={handleUpgrade}
              />
            </ExpandableSection>
          )}
        </SpaceBetween>
      )}

      {/* Pagination */}
      {!hasNoEngines && !hasNoResults && totalPages > 1 && (
        <Pagination
          currentPageIndex={currentPageIndex}
          pagesCount={totalPages}
          onChange={({ detail }) =>
            setCurrentPageIndex(detail.currentPageIndex)
          }
        />
      )}
    </SpaceBetween>
  );
}
