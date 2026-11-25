/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The wave's databases on an execution User Task page, with the operator's
 * decision for each one the task is for (04 §2): carry on, run the Async Task
 * that failed for it again, or exclude it from the wave.
 *
 * Every database of the wave is listed, including the ones the task is not
 * for and the ones already excluded, so the page always accounts for the whole
 * wave. The rules — defaults, which rows need a value typed in, what blocks
 * submitting — live in `wave-database-decisions.ts`.
 *
 * On the task that decides on cutover (UA3), each row also shows its last
 * comparison result, and Continue for a database whose comparison did not pass
 * is confirmed first (06 §6.16).
 */
import React, { useState } from 'react';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Textarea from '@cloudscape-design/components/textarea';
import { useTranslation } from 'react-i18next';

import { executionSettingsRulesOf } from './execution-settings-rules';
import {
  ValidationConfirmBody,
  ValidationVerdictCell,
} from './ValidationResults';
import {
  needsCutoverConfirmation,
  taskNameOfPrefix,
  type DatabaseDecision,
  type DatabaseDecisionResult,
  type WaveDatabaseRow,
} from './wave-database-decisions';

type Item = WaveDatabaseRow & { id: string };

/** `readOnly`: the task is completed, so nothing is waiting on the user. */
const RowStatus: React.FC<{ row: WaveDatabaseRow; readOnly: boolean }> = ({
  row,
  readOnly,
}) => {
  const { t } = useTranslation('engine-database');
  const stepHeader = (prefix: string) =>
    t(`executionTask.tasks.${taskNameOfPrefix(prefix)}.header`);

  if (row.state === 'excluded') {
    return (
      <StatusIndicator type="stopped">
        {row.excludedBy
          ? t('executionTask.databases.status.excludedAt', {
              step: stepHeader(row.excludedBy),
            })
          : t('executionTask.databases.status.excluded')}
      </StatusIndicator>
    );
  }
  if (!row.applies) {
    return (
      <Box color="text-status-inactive">
        {t(
          row.reason === 'not-on-path'
            ? 'executionTask.databases.status.notOnPath'
            : 'executionTask.databases.status.notDue',
        )}
      </Box>
    );
  }
  if (row.retrying) {
    return (
      <StatusIndicator type="warning">
        {t('executionTask.databases.status.retrying', {
          step: stepHeader(row.retrying.step),
        })}
      </StatusIndicator>
    );
  }
  return (
    <StatusIndicator type={readOnly ? 'success' : 'pending'}>
      {t(
        readOnly
          ? 'executionTask.databases.status.applied'
          : 'executionTask.databases.status.applies',
      )}
    </StatusIndicator>
  );
};

export const WaveDatabaseTable: React.FC<{
  rows: Record<string, WaveDatabaseRow>;
  decisions: Record<string, DatabaseDecision>;
  onChange: (id: string, decision: DatabaseDecision) => void;
  /** A completed task: show what was decided instead of the controls. */
  readOnly: boolean;
  /** UA3, for an engine that does not list each row's choices: a database can
   * also be sent back to export and import again. */
  offersRefresh?: boolean;
  /** The page shows the failure that sent the databases back, which holds
   * each one's error. */
  failureShown: boolean;
}> = ({
  rows,
  decisions,
  onChange,
  readOnly,
  offersRefresh = false,
  failureShown,
}) => {
  const { t } = useTranslation('engine-database');
  // The database whose exclusion is waiting on the dialog, and its reason.
  const [excluding, setExcluding] = useState<string | undefined>();
  const [reason, setReason] = useState('');
  // The database whose Continue, with a comparison that did not pass, is
  // waiting on the dialog.
  const [confirming, setConfirming] = useState<string | undefined>();

  const items: Item[] = Object.entries(rows).map(([id, row]) => ({
    id,
    ...row,
  }));
  const applicable = items.filter((item) => item.applies).length;
  const showsValidation = items.some((item) => item.validation !== undefined);

  const resultLabel = (result: DatabaseDecisionResult) =>
    t(`executionTask.databases.decision.${result}`);

  const decisionCell = (item: Item) => {
    if (!item.applies) return <Box color="text-status-inactive">—</Box>;
    if (readOnly) {
      return item.result ? resultLabel(item.result) : '—';
    }
    const decision = decisions[item.id];
    const goOn: DatabaseDecisionResult = item.retrying ? 'retry' : 'completed';
    const choices: DatabaseDecisionResult[] =
      item.choices ??
      (offersRefresh ? [goOn, 'refresh', 'excluded'] : [goOn, 'excluded']);
    const options = choices.map((value) => ({
      value,
      label: resultLabel(value),
    }));
    return (
      <SpaceBetween size="xxs">
        {/* Rendered over the page: inside a table the list would open within
            the table's scroll area and be cut off. */}
        <Select
          expandToViewport
          selectedOption={
            options.find((o) => o.value === decision?.result) ?? null
          }
          placeholder={t('executionTask.databases.choose')}
          options={options}
          ariaLabel={t('executionTask.databases.decisionFor', {
            db: item.dbIdentifier,
          })}
          onChange={({ detail }) => {
            const value = detail.selectedOption.value as DatabaseDecisionResult;
            if (value === 'excluded') {
              setReason(decision?.excludedReason ?? '');
              setExcluding(item.id);
              return;
            }
            if (needsCutoverConfirmation(item, value)) {
              setConfirming(item.id);
              return;
            }
            onChange(item.id, { ...decision, result: value });
          }}
        />
        {decision?.result === 'excluded' && decision.excludedReason && (
          <Box variant="small" color="text-body-secondary">
            {decision.excludedReason}
          </Box>
        )}
      </SpaceBetween>
    );
  };

  const excludingRow = excluding ? rows[excluding] : undefined;
  const confirmingRow = confirming ? rows[confirming] : undefined;

  return (
    <>
      <Table
        variant="embedded"
        items={items}
        trackBy="id"
        header={
          <Header
            variant="h3"
            counter={`(${applicable}/${items.length})`}
            description={t(
              readOnly
                ? 'executionTask.databases.descriptionCompleted'
                : 'executionTask.databases.description',
            )}
          >
            {t('executionTask.databases.header')}
          </Header>
        }
        columnDefinitions={[
          {
            id: 'database',
            header: t('executionTask.databases.column.database'),
            cell: (item) => item.dbIdentifier,
          },
          {
            id: 'path',
            header: t('executionTask.databases.column.path'),
            cell: (item) => t(`executionTask.databases.path.${item.path}`),
          },
          {
            id: 'mode',
            header: t('executionTask.databases.column.mode'),
            cell: (item) => t(`executionTask.databases.mode.${item.mode}`),
          },
          {
            id: 'status',
            header: t('executionTask.databases.column.status'),
            cell: (item) => <RowStatus row={item} readOnly={readOnly} />,
          },
          {
            id: 'previous',
            header: t('executionTask.databases.column.previous'),
            cell: (item) =>
              item.retrying ? (
                <SpaceBetween size="xxs">
                  {item.retrying.message && !failureShown && (
                    <Box variant="small">{item.retrying.message}</Box>
                  )}
                  {item.retrying.importStarted && (
                    <StatusIndicator type="warning">
                      {t('executionTask.databases.importStarted')}
                    </StatusIndicator>
                  )}
                </SpaceBetween>
              ) : (
                <Box color="text-status-inactive">—</Box>
              ),
          },
          ...(showsValidation
            ? [
                {
                  id: 'validation',
                  header: t('executionTask.validation.column.result'),
                  cell: (item: Item) => (
                    <ValidationVerdictCell validation={item.validation} />
                  ),
                  minWidth: 180,
                },
              ]
            : []),
          {
            id: 'decision',
            header: t('executionTask.databases.column.decision'),
            cell: decisionCell,
            minWidth: 180,
          },
        ]}
      />

      <Modal
        visible={confirming !== undefined}
        onDismiss={() => setConfirming(undefined)}
        header={t('executionTask.validation.confirm.header', {
          db: confirmingRow?.dbIdentifier ?? '',
        })}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setConfirming(undefined)}>
                {t('executionTask.validation.confirm.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  if (confirming) {
                    onChange(confirming, {
                      ...decisions[confirming],
                      result: 'completed',
                    });
                  }
                  setConfirming(undefined);
                }}
              >
                {t('executionTask.validation.confirm.confirm')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {confirmingRow?.validation && (
          <ValidationConfirmBody
            validation={confirmingRow.validation}
            dbIdentifier={confirmingRow.dbIdentifier}
          />
        )}
      </Modal>

      <Modal
        visible={excluding !== undefined}
        onDismiss={() => setExcluding(undefined)}
        header={t('executionTask.databases.exclude.header', {
          db: excludingRow?.dbIdentifier ?? '',
        })}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setExcluding(undefined)}>
                {t('executionTask.databases.exclude.cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={!reason.trim()}
                onClick={() => {
                  if (excluding) {
                    onChange(excluding, {
                      ...decisions[excluding],
                      result: 'excluded',
                      excludedReason: reason.trim(),
                    });
                  }
                  setExcluding(undefined);
                }}
              >
                {t('executionTask.databases.exclude.confirm')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <Box variant="p">
            {t('executionTask.databases.exclude.body', {
              db: excludingRow?.dbIdentifier ?? '',
            })}
          </Box>
          {/* MAT leaves what the database already put on AWS in place (06
              D-6), so say what that is before it is too late to ask. */}
          {(excludingRow?.targetLoaded ||
            excludingRow?.retrying?.importStarted ||
            excludingRow?.syncRunning) && (
            <Alert
              type="warning"
              header={t('executionTask.databases.exclude.leftBehindHeader')}
            >
              <SpaceBetween size="xs">
                {(excludingRow.targetLoaded ||
                  excludingRow.retrying?.importStarted) && (
                  <Box variant="p">
                    {t(
                      executionSettingsRulesOf(excludingRow.engine)
                        .leftBehindWording.excludeTargetLoaded,
                    )}
                  </Box>
                )}
                {excludingRow.syncRunning && (
                  <Box variant="p">
                    {t(
                      executionSettingsRulesOf(excludingRow.engine)
                        .leftBehindWording.excludeSyncRunning,
                    )}
                  </Box>
                )}
              </SpaceBetween>
            </Alert>
          )}
          <FormField
            label={t('executionTask.databases.exclude.reasonLabel')}
            description={t('executionTask.databases.exclude.reasonDescription')}
          >
            <Textarea
              value={reason}
              onChange={({ detail }) => setReason(detail.value)}
              rows={3}
            />
          </FormField>
        </SpaceBetween>
      </Modal>
    </>
  );
};
