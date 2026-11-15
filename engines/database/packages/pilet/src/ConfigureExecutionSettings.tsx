/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Header from '@cloudscape-design/components/header';
import Table from '@cloudscape-design/components/table';
import Toggle from '@cloudscape-design/components/toggle';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import FormField from '@cloudscape-design/components/form-field';
import Modal from '@cloudscape-design/components/modal';
import type { IConfigureExecutionSettingsRow as SettingsRow } from '@mat/engine-database-api';
import { isTargetVpcCidr } from '@mat/engine-database-api/dist/schema/execution-settings.js';
import { HeaderWithTooltip } from './InventoryTable';
import { taskNameOfPrefix } from './wave-database-decisions';
import {
  executionSettingsRulesOf,
  rowsByEngine,
  type IStrategyColumnsProps,
} from './execution-settings-rules';
import {
  EngineDatabaseApiContext,
  useEngineDatabaseApi,
  createEngineDatabaseApiClient,
} from './api-client';

const ACCOUNT_ID_PATTERN = /^\d{12}$/;

function rulesOf(row: SettingsRow) {
  return executionSettingsRulesOf(row.sourceEngine);
}

function isHybrid(row: SettingsRow): boolean {
  return row.executionMode === 'hybrid';
}

/** A wave of the migration's wave plan, as the shell hands it to the page. */
interface PlanWave {
  id: string;
  name: string;
  order: number;
  status: string;
  entityIds: string[];
  movedEntities?: Record<string, { toWaveId: string; movedAt: string }>;
}

/** Where a database goes on submit: the wave id it moves to, or `new`. */
const NEW_WAVE = 'new';

type PreviousRun = NonNullable<SettingsRow['previous']>;
type RerunChoice = PreviousRun['defaultChoice'];
const RERUN_CHOICES: RerunChoice[] = ['continue', 'restart', 'exclude'];

const STEP_STATUS_INDICATOR = {
  pending: 'pending',
  running: 'in-progress',
  succeeded: 'success',
  failed: 'error',
  skipped: 'stopped',
} as const;

/** As the engine decides: MAT assumes a role there, and an engine may need it with No too. */
function needsAccount(row: SettingsRow): boolean {
  return isHybrid(row) || !!rulesOf(row).needsTargetAccountWhenManual?.(row);
}

function isAccountIdInvalid(row: SettingsRow): boolean {
  return (
    needsAccount(row) &&
    !!row.targetAwsAccountId &&
    !ACCOUNT_ID_PATTERN.test(row.targetAwsAccountId)
  );
}

function isVpcCidrInvalid(row: SettingsRow): boolean {
  return !isTargetVpcCidr(row.targetVpcCidr ?? '');
}

const ConfigureExecutionSettingsContent: React.FC<{
  token: string;
  waves?: PlanWave[];
}> = ({ token, waves }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const taskStateQuery = useQuery(
    api.configureExecutionSettings.getState.queryOptions({ token }),
  );

  // A wave's task finds its databases by entity id, so it needs no pinned
  // revision; the engine reports it when neither is there.
  const databasesQuery = useQuery({
    ...api.configureExecutionSettings.getDatabases.queryOptions({ token }),
    enabled: !!taskStateQuery.data,
    retry: false,
  });

  // Edits stay local until Save, so a half-typed account ID never reaches
  // the engine.
  const [draftRows, setDraftRows] = useState<SettingsRow[]>([]);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (databasesQuery.data) {
      setDraftRows(databasesQuery.data.rows);
      setDirty(false);
    }
  }, [databasesQuery.data]);

  // What a re-run does with each database the wave's roster has a record of
  // (06 D-3 (1)). Empty on a first run, where no row has `previous`.
  const [rerun, setRerun] = useState<Record<string, RerunChoice>>({});
  useEffect(() => {
    if (databasesQuery.data) {
      setRerun((current) =>
        Object.fromEntries(
          databasesQuery.data.rows.flatMap((row) =>
            row.previous && !row.previous.movedOut
              ? [
                  [
                    row.dbIdentifier,
                    current[row.dbIdentifier] ?? row.previous.defaultChoice,
                  ],
                ]
              : [],
          ),
        ),
      );
    }
  }, [databasesQuery.data]);
  const isRerun = Object.keys(rerun).length > 0;

  // Where each database moves on submit (13). A database left out stays.
  const [moves, setMoves] = useState<Record<string, string>>({});
  const [confirmingMoves, setConfirmingMoves] = useState(false);

  const stays = useCallback(
    (row: SettingsRow) =>
      rerun[row.dbIdentifier] !== 'exclude' && !moves[row.dbIdentifier],
    [rerun, moves],
  );

  // The waves a database can go to: the other ones not started yet.
  const destinations = useMemo(
    () =>
      (waves ?? [])
        .filter(
          (w) => w.status === 'planned' && w.id !== taskStateQuery.data?.waveId,
        )
        .sort((a, b) => a.order - b.order),
    [waves, taskStateQuery.data?.waveId],
  );
  const waveModesQuery = useQuery({
    ...api.configureExecutionSettings.getWaveModes.queryOptions({
      token,
      waves: destinations.map((w) => ({ id: w.id, entityIds: w.entityIds })),
    }),
    enabled: destinations.length > 0,
  });
  const waveModes = useMemo(
    () => new Map((waveModesQuery.data?.waves ?? []).map((w) => [w.id, w])),
    [waveModesQuery.data],
  );
  const waveName = useCallback(
    (id: string) =>
      id === NEW_WAVE
        ? t('configureExecutionSettings.wave.newWaveName')
        : ((waves ?? []).find((w) => w.id === id)?.name ?? id),
    [waves, t],
  );

  const updateRow = useCallback(
    (dbIdentifier: string, patch: Partial<SettingsRow>) => {
      setDraftRows((rows) =>
        rows.map((row) =>
          row.dbIdentifier === dbIdentifier ? { ...row, ...patch } : row,
        ),
      );
      setDirty(true);
    },
    [],
  );

  const updateMutation = useMutation(
    api.configureExecutionSettings.update.mutationOptions({
      onSuccess: () => {
        databasesQuery.refetch();
      },
    }),
  );

  const submitMutation = useMutation(
    api.configureExecutionSettings.submit.mutationOptions({
      onSuccess: () => {
        taskStateQuery.refetch();
      },
    }),
  );

  const toUpdateInput = useCallback(
    () => ({
      token,
      databases: draftRows.map((row) => ({
        dbIdentifier: row.dbIdentifier,
        executionMode: row.executionMode,
        // A moved database is not checked here, so a half-typed account ID
        // or range it carries is left unsaved rather than refusing the save.
        targetAwsAccountId:
          moves[row.dbIdentifier] &&
          !ACCOUNT_ID_PATTERN.test(row.targetAwsAccountId ?? '')
            ? undefined
            : row.targetAwsAccountId || undefined,
        targetVpcCidr:
          moves[row.dbIdentifier] && isVpcCidrInvalid(row)
            ? undefined
            : row.targetVpcCidr?.trim() || undefined,
        ...rulesOf(row).strategySettingsToSave(row),
      })),
    }),
    [token, draftRows, moves],
  );

  const handleSave = useCallback(() => {
    updateMutation.mutate(toUpdateInput());
  }, [updateMutation, toUpdateInput]);

  // Submit always saves first: the engine only accepts a submit once every
  // database has a saved entry, and the table already shows a value for each.
  const submitNow = useCallback(async () => {
    setConfirmingMoves(false);
    try {
      await updateMutation.mutateAsync(toUpdateInput());
    } catch {
      return;
    }
    const hasMoves = Object.keys(moves).length > 0;
    submitMutation.mutate({
      token,
      ...(isRerun ? { rerun } : {}),
      ...(hasMoves ? { moves } : {}),
    });
  }, [
    updateMutation,
    submitMutation,
    toUpdateInput,
    token,
    isRerun,
    rerun,
    moves,
  ]);
  // A move is confirmed first: the wave goes on without the database.
  const handleSubmit = useCallback(() => {
    if (Object.keys(moves).length > 0) setConfirmingMoves(true);
    else void submitNow();
  }, [moves, submitNow]);

  if (taskStateQuery.isLoading) {
    return <Spinner size="large" />;
  }

  if (taskStateQuery.error) {
    return (
      <Alert type="error" header={t('common.errorLoadingTask')}>
        {taskStateQuery.error.message}
      </Alert>
    );
  }

  const taskState = taskStateQuery.data;
  if (!taskState) {
    return (
      <Alert type="warning" header={t('common.noTaskFound')}>
        {t('configureExecutionSettings.noTaskMessage')}
      </Alert>
    );
  }

  const isCompleted = taskState.status === 'completed';
  // A database excluded on a re-run takes no part in the wave, so its
  // settings are not checked.
  const stayingRows = draftRows.filter(stays);
  const hasInvalid =
    stayingRows.some(isAccountIdInvalid) ||
    stayingRows.some(isVpcCidrInvalid) ||
    stayingRows.some((row) => !!rulesOf(row).hasInvalidSettings?.(row));
  const hasMissingAccount = stayingRows.some(
    (row) => needsAccount(row) && !row.targetAwsAccountId,
  );
  const stayingByEngine = rowsByEngine(stayingRows);
  const missingSettingsNotes = stayingByEngine.flatMap(
    ([{ missingSettingsNote }, rows]) =>
      missingSettingsNote && rows.some(missingSettingsNote.appliesTo)
        ? [missingSettingsNote.key]
        : [],
  );
  const mixedModesNotes = stayingByEngine.flatMap(
    ([{ mixedModesNote }, rows]) =>
      mixedModesNote && rows.some(isHybrid) && !rows.every(isHybrid)
        ? [mixedModesNote]
        : [],
  );
  const excludesAll = draftRows.length > 0 && stayingRows.length === 0;
  const waveWarnings = stayingByEngine.flatMap(
    ([rules, rows]) => rules.waveWarnings?.(rows) ?? [],
  );
  const movedRows = draftRows.filter((row) => moves[row.dbIdentifier]);
  // The destination's counts, for an engine that refuses a wave mixing Yes and No.
  const modesAt = (row: SettingsRow, waveId: string) =>
    rulesOf(row).mixedModesNote ? waveModes.get(waveId) : undefined;
  // The kind of database the destination already holds that this one is not.
  const mixesAt = (row: SettingsRow, waveId: string) => {
    const counts = modesAt(row, waveId);
    if (!counts) return undefined;
    if (isHybrid(row) && counts.manual > 0) return 'dba' as const;
    if (!isHybrid(row) && counts.hybrid > 0) return 'hybrid' as const;
    return undefined;
  };
  const chosen = (choice: RerunChoice) =>
    draftRows.filter(
      (row) => row.previous && rerun[row.dbIdentifier] === choice,
    );
  const names = (rows: SettingsRow[]) =>
    rows.map((row) => row.dbIdentifier).join(', ');
  const pathChanged = chosen('continue').filter(
    (row) => row.previous?.continueMode !== row.executionMode,
  );
  const restartedLoaded = chosen('restart').filter(
    (row) => row.previous?.targetLoaded,
  );
  const leftSyncRunning = [...chosen('restart'), ...chosen('exclude')].filter(
    (row) => row.previous?.syncRunning,
  );
  const continueNotes = rowsByEngine(chosen('continue')).flatMap(
    ([{ continueNote }, rows]) => {
      const noted = rows.filter((row) => continueNote?.appliesTo(row));
      return continueNote && noted.length > 0
        ? [{ key: continueNote.key, rows: noted }]
        : [];
    },
  );
  const continuedFinished = chosen('continue').filter(
    (row) => row.previous?.finished,
  );
  const stepHeader = (prefix: string) =>
    prefix === 'configure-execution-settings'
      ? t('configureExecutionSettings.title')
      : t(`executionTask.tasks.${taskNameOfPrefix(prefix)}.header`);
  const mutationError = (updateMutation.error ?? submitMutation.error) as {
    message: string;
  } | null;
  const strategyColumnsProps: IStrategyColumnsProps = {
    rows: draftRows,
    t,
    isCompleted,
    updateRow,
  };

  return (
    <SpaceBetween size="m">
      {isCompleted && (
        <Alert
          type="success"
          header={t('configureExecutionSettings.submittedHeader')}
        />
      )}

      {databasesQuery.error && (
        <Alert type="error" header={t('common.errorLoadingTask')}>
          {databasesQuery.error.message}
        </Alert>
      )}

      <Table
        data-testid="execution-settings-table"
        loading={databasesQuery.isLoading}
        loadingText={t('common.loading')}
        items={draftRows}
        trackBy="dbIdentifier"
        variant="container"
        wrapLines
        header={
          <Header
            variant="h2"
            counter={`(${draftRows.length})`}
            description={
              isRerun
                ? t('configureExecutionSettings.rerun.description')
                : t('configureExecutionSettings.description')
            }
            actions={
              !isCompleted && (
                <SpaceBetween direction="horizontal" size="xs">
                  <Button
                    onClick={handleSave}
                    loading={updateMutation.isPending}
                    disabled={!dirty || hasInvalid}
                  >
                    {t('common.save')}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleSubmit}
                    loading={submitMutation.isPending}
                    disabled={
                      databasesQuery.isLoading ||
                      !!databasesQuery.error ||
                      hasInvalid ||
                      hasMissingAccount ||
                      missingSettingsNotes.length > 0 ||
                      mixedModesNotes.length > 0 ||
                      excludesAll ||
                      pathChanged.length > 0
                    }
                  >
                    {t('common.submit')}
                  </Button>
                </SpaceBetween>
              )
            }
          >
            {t('configureExecutionSettings.title')}
          </Header>
        }
        empty={
          <Box textAlign="center" color="text-body-secondary">
            {t('configureExecutionSettings.noDatabases')}
          </Box>
        }
        columnDefinitions={[
          {
            id: 'dbIdentifier',
            header: t('common.database'),
            cell: (row) => row.dbIdentifier,
            isRowHeader: true,
          },
          ...(isRerun
            ? [
                {
                  id: 'previous',
                  header: t(
                    'configureExecutionSettings.rerun.columns.previous',
                  ),
                  minWidth: 200,
                  cell: (row: SettingsRow) => {
                    const previous = row.previous;
                    if (!previous) {
                      return (
                        <Box color="text-status-inactive">
                          {t('configureExecutionSettings.rerun.notRunYet')}
                        </Box>
                      );
                    }
                    if (previous.state === 'excluded') {
                      return (
                        <SpaceBetween size="xxs">
                          <StatusIndicator type="stopped">
                            {previous.excludedBy
                              ? t('executionTask.databases.status.excludedAt', {
                                  step: stepHeader(previous.excludedBy),
                                })
                              : t('executionTask.databases.status.excluded')}
                          </StatusIndicator>
                          {previous.excludedReason && (
                            <Box variant="small">{previous.excludedReason}</Box>
                          )}
                        </SpaceBetween>
                      );
                    }
                    const last = previous.lastStep;
                    if (!last) return '-';
                    return (
                      <SpaceBetween size="xxs">
                        <StatusIndicator
                          type={STEP_STATUS_INDICATOR[last.status]}
                        >
                          {`${stepHeader(last.step)}: ${t(
                            `executionTask.databases.stepStatus.${last.status}`,
                          )}`}
                        </StatusIndicator>
                        {last.message && (
                          <Box variant="small">{last.message}</Box>
                        )}
                      </SpaceBetween>
                    );
                  },
                },
                {
                  id: 'next',
                  header: t('configureExecutionSettings.rerun.columns.next'),
                  minWidth: 180,
                  cell: (row: SettingsRow) => {
                    const choice = rerun[row.dbIdentifier];
                    if (!row.previous || !choice) return '-';
                    const option = (value: RerunChoice) => ({
                      value,
                      label: t(
                        `configureExecutionSettings.rerun.choice.${value}`,
                      ),
                    });
                    return (
                      <Select
                        selectedOption={option(choice)}
                        options={RERUN_CHOICES.map(option)}
                        disabled={isCompleted || !!moves[row.dbIdentifier]}
                        ariaLabel={`${t('configureExecutionSettings.rerun.columns.next')} ${row.dbIdentifier}`}
                        onChange={({ detail }) =>
                          setRerun((current) => ({
                            ...current,
                            [row.dbIdentifier]: detail.selectedOption
                              .value as RerunChoice,
                          }))
                        }
                      />
                    );
                  },
                },
              ]
            : []),
          {
            id: 'executionMode',
            header: (
              <HeaderWithTooltip
                label={t('configureExecutionSettings.columns.executionMode')}
                description={t('configureExecutionSettings.help.executionMode')}
              />
            ),
            minWidth: 180,
            cell: (row) => (
              <Toggle
                checked={isHybrid(row)}
                disabled={isCompleted || row.hybridLocked}
                ariaLabel={`${t('configureExecutionSettings.columns.executionMode')} ${row.dbIdentifier}`}
                onChange={({ detail }) => {
                  const executionMode = detail.checked ? 'hybrid' : 'dba';
                  // A database that needs no account in this mode has no use
                  // for it, and the engine drops it on save.
                  updateRow(row.dbIdentifier, {
                    executionMode,
                    ...(needsAccount({ ...row, executionMode })
                      ? {}
                      : { targetAwsAccountId: '' }),
                  });
                }}
              >
                {isHybrid(row)
                  ? t('configureExecutionSettings.executionMode.hybrid')
                  : t('configureExecutionSettings.executionMode.dba')}
              </Toggle>
            ),
          },
          {
            id: 'path',
            header: t('configureExecutionSettings.columns.path'),
            cell: (row) => t(rulesOf(row).pathLabelKey(row)),
          },
          {
            id: 'wave',
            header: (
              <HeaderWithTooltip
                label={t('configureExecutionSettings.columns.wave')}
                description={t('configureExecutionSettings.help.wave')}
              />
            ),
            minWidth: 240,
            cell: (row) => {
              if (row.previous?.movedOut) {
                return (
                  <StatusIndicator type="info">
                    {t('configureExecutionSettings.wave.moved')}
                  </StatusIndicator>
                );
              }
              const keep = {
                value: '',
                label: t('configureExecutionSettings.wave.keep'),
              };
              const options = [
                keep,
                ...destinations.map((w) => {
                  const counts = modesAt(row, w.id);
                  return {
                    value: w.id,
                    label: w.name,
                    description: counts
                      ? t('configureExecutionSettings.wave.counts', counts)
                      : t('configureExecutionSettings.wave.notStarted'),
                  };
                }),
                {
                  value: NEW_WAVE,
                  label: t('configureExecutionSettings.wave.newWave'),
                },
              ];
              const selected = moves[row.dbIdentifier] ?? '';
              const syncStillRunning = !!row.previous?.syncRunning;
              const disabledReason = syncStillRunning
                ? t(rulesOf(row).leftBehindWording.moveSyncRunning)
                : undefined;
              const mix = selected ? mixesAt(row, selected) : undefined;
              return (
                <FormField
                  description={!isCompleted ? disabledReason : undefined}
                  warningText={
                    mix
                      ? t('configureExecutionSettings.wave.mixesDestination', {
                          name: waveName(selected),
                          mode: t(
                            `configureExecutionSettings.executionMode.${mix}`,
                          ),
                        })
                      : undefined
                  }
                >
                  <Select
                    selectedOption={
                      options.find((o) => o.value === selected) ?? keep
                    }
                    options={options}
                    disabled={isCompleted || !!disabledReason}
                    ariaLabel={`${t('configureExecutionSettings.columns.wave')} ${row.dbIdentifier}`}
                    onChange={({ detail }) =>
                      setMoves((current) => {
                        const next = { ...current };
                        const value = detail.selectedOption.value;
                        if (value) next[row.dbIdentifier] = value;
                        else delete next[row.dbIdentifier];
                        return next;
                      })
                    }
                  />
                </FormField>
              );
            },
          },
          {
            id: 'recommendReason',
            header: t('configureExecutionSettings.columns.recommendReason'),
            minWidth: 240,
            cell: (row) =>
              row.hybridLocked
                ? rulesOf(row)
                    .hybridLockReasons(row)
                    .map(({ key, count }) =>
                      t(`configureExecutionSettings.recommendReason.${key}`, {
                        count,
                      }),
                    )
                    .join(' ')
                : '-',
          },
          ...rowsByEngine(draftRows).flatMap(([rules]) =>
            rules.strategyColumns(strategyColumnsProps),
          ),
          {
            id: 'targetAWSRegion',
            header: t('configureExecutionSettings.columns.targetRegion'),
            cell: (row) => row.targetAWSRegion ?? '-',
          },
          {
            id: 'targetAwsAccountId',
            header: (
              <HeaderWithTooltip
                label={t(
                  'configureExecutionSettings.columns.targetAwsAccountId',
                )}
                description={t(
                  'configureExecutionSettings.help.targetAwsAccountId',
                )}
              />
            ),
            minWidth: 200,
            cell: (row) => (
              <FormField
                errorText={
                  isAccountIdInvalid(row)
                    ? t('configureExecutionSettings.targetAwsAccountIdInvalid')
                    : undefined
                }
              >
                <Input
                  type="text"
                  inputMode="numeric"
                  value={row.targetAwsAccountId ?? ''}
                  placeholder={needsAccount(row) ? '123456789012' : undefined}
                  disabled={isCompleted || !needsAccount(row)}
                  invalid={isAccountIdInvalid(row)}
                  ariaLabel={`${t('configureExecutionSettings.columns.targetAwsAccountId')} ${row.dbIdentifier}`}
                  onChange={({ detail }) =>
                    updateRow(row.dbIdentifier, {
                      targetAwsAccountId: detail.value.trim(),
                    })
                  }
                />
              </FormField>
            ),
          },
          {
            id: 'targetVpcCidr',
            header: (
              <HeaderWithTooltip
                label={t('configureExecutionSettings.columns.targetVpcCidr')}
                description={t('configureExecutionSettings.help.targetVpcCidr')}
              />
            ),
            minWidth: 180,
            cell: (row) => (
              <FormField
                errorText={
                  isVpcCidrInvalid(row)
                    ? t('configureExecutionSettings.targetVpcCidrInvalid')
                    : undefined
                }
              >
                <Input
                  type="text"
                  value={row.targetVpcCidr ?? ''}
                  placeholder="10.1.0.0/16"
                  disabled={isCompleted}
                  invalid={isVpcCidrInvalid(row)}
                  ariaLabel={`${t('configureExecutionSettings.columns.targetVpcCidr')} ${row.dbIdentifier}`}
                  onChange={({ detail }) =>
                    updateRow(row.dbIdentifier, {
                      targetVpcCidr: detail.value.trim(),
                    })
                  }
                />
              </FormField>
            ),
          },
        ]}
      />

      {!isCompleted && hasMissingAccount && draftRows.length > 0 && (
        <Alert type="info">
          {t('configureExecutionSettings.targetAwsAccountIdRequired')}
        </Alert>
      )}

      {!isCompleted &&
        [...missingSettingsNotes, ...mixedModesNotes].map((key) => (
          <Alert key={key} type="info">
            {t(key)}
          </Alert>
        ))}

      {!isCompleted &&
        waveWarnings.map((key) => (
          <Alert key={key} type="warning">
            {t(key)}
          </Alert>
        ))}

      {!isCompleted && excludesAll && (
        <Alert type="error">
          {movedRows.length > 0
            ? t('configureExecutionSettings.wave.movesAll')
            : t('configureExecutionSettings.rerun.excludesAll')}
        </Alert>
      )}

      {isCompleted && movedRows.length > 0 && (
        <Alert type="info">
          {t('configureExecutionSettings.wave.submittedMoves', {
            moves: movedRows
              .map(
                (row) =>
                  `${row.dbIdentifier} → ${waveName(moves[row.dbIdentifier])}`,
              )
              .join(', '),
          })}
        </Alert>
      )}

      <Modal
        visible={confirmingMoves}
        onDismiss={() => setConfirmingMoves(false)}
        header={t('configureExecutionSettings.wave.confirm.header')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setConfirmingMoves(false)}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void submitNow()}>
                {t('configureExecutionSettings.wave.confirm.proceed')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="s">
          <Box>
            {t('configureExecutionSettings.wave.confirm.stay', {
              dbs: names(stayingRows),
            })}
          </Box>
          <Box>
            {t('configureExecutionSettings.wave.confirm.move', {
              moves: movedRows
                .map(
                  (row) =>
                    `${row.dbIdentifier} → ${waveName(moves[row.dbIdentifier])}`,
                )
                .join(', '),
            })}
          </Box>
          <Box color="text-body-secondary">
            {t('configureExecutionSettings.wave.confirm.note')}
          </Box>
        </SpaceBetween>
      </Modal>

      {!isCompleted && pathChanged.length > 0 && (
        <Alert type="error">
          {t('configureExecutionSettings.rerun.pathChanged', {
            dbs: names(pathChanged),
          })}
        </Alert>
      )}

      {!isCompleted &&
        continueNotes.map(({ key, rows }) => (
          <Alert key={key} type="info">
            {t(key, { dbs: names(rows) })}
          </Alert>
        ))}

      {!isCompleted && continuedFinished.length > 0 && (
        <Alert type="info">
          {t('configureExecutionSettings.rerun.finishedContinue', {
            dbs: names(continuedFinished),
          })}
        </Alert>
      )}

      {!isCompleted &&
        rowsByEngine(restartedLoaded).map(([rules, rows]) => (
          <Alert key={`loaded-${rules.sourceEngine}`} type="warning">
            {t(rules.leftBehindWording.rerunTargetLoaded, {
              dbs: names(rows),
            })}
          </Alert>
        ))}

      {!isCompleted &&
        rowsByEngine(leftSyncRunning).map(([rules, rows]) => (
          <Alert key={`running-${rules.sourceEngine}`} type="warning">
            {t(rules.leftBehindWording.rerunSyncRunning, {
              dbs: names(rows),
            })}
          </Alert>
        ))}

      {mutationError && <Alert type="error">{mutationError.message}</Alert>}
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface ConfigureExecutionSettingsExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  navigate: (path: string) => void;
  /** The migration's wave plan, for the waves a database can be moved to. */
  waves?: PlanWave[];
}

const ConfigureExecutionSettings: React.FC<{
  params: ConfigureExecutionSettingsExtensionParams;
}> = ({ params }) => {
  const { token, engineUrl } = params;

  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(engineUrl),
    [engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineDatabaseApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <ConfigureExecutionSettingsContent token={token} waves={params.waves} />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default ConfigureExecutionSettings;
