/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Reference table mapping each execution task's short id to what it does.
 *
 * The ids — `UA1`, `A1` — appear on an Oracle task page's caption and in the
 * BPMN element ids, and this table is where someone who meets one there or in
 * an issue report can decode it.
 *
 * Rendered as an ExpandableSection on the migration overview, collapsed by
 * default: it is reference material, not something to read before starting.
 */
import React from 'react';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import { useTranslation } from 'react-i18next';

import {
  EXECUTION_TASK_DESCRIPTORS,
  executionTaskPosition,
  type ExecutionTaskDescriptor,
} from './execution-task-descriptors';

export const ExecutionTaskGlossary: React.FC = () => {
  const { t } = useTranslation('engine-database');

  return (
    <ExpandableSection
      variant="container"
      headerText={t('executionTask.glossary.title')}
      headerDescription={t('executionTask.glossary.description')}
    >
      <SpaceBetween size="m">
        {/* The decoding rule, so an id that is not in this table, such as a
            gateway's, is still legible. */}
        <Box variant="p" color="text-body-secondary">
          {t('executionTask.glossary.scheme')}
        </Box>
        <Box variant="p" color="text-body-secondary">
          {t('executionTask.glossary.numbering')}
        </Box>

        <Table
          variant="embedded"
          items={EXECUTION_TASK_DESCRIPTORS.filter((d) => d.shortId)}
          columnDefinitions={[
            {
              id: 'shortId',
              header: t('executionTask.glossary.columnId'),
              cell: (d: ExecutionTaskDescriptor) => <Badge>{d.shortId}</Badge>,
              width: 110,
            },
            {
              id: 'action',
              header: t('executionTask.glossary.columnAction'),
              cell: (d: ExecutionTaskDescriptor) =>
                t(`executionTask.tasks.${d.name}.header`),
              minWidth: 220,
            },
            {
              id: 'runner',
              header: t('executionTask.glossary.columnRunner'),
              cell: (d: ExecutionTaskDescriptor) =>
                t(
                  d.type === 'async'
                    ? 'executionTask.glossary.runnerMat'
                    : 'executionTask.glossary.runnerYou',
                ),
              width: 130,
            },
            {
              id: 'stage',
              header: t('executionTask.glossary.columnStage'),
              cell: (d: ExecutionTaskDescriptor) => {
                const stage = t(`executionTask.stage.${d.stage}`);
                const stepOfStage = executionTaskPosition(d);
                return stepOfStage
                  ? `${stage} ${stepOfStage.step}/${stepOfStage.total}`
                  : stage;
              },
              width: 170,
            },
            {
              id: 'conditional',
              header: t('executionTask.glossary.columnAlwaysRuns'),
              cell: (d: ExecutionTaskDescriptor) =>
                t(
                  d.conditional
                    ? 'executionTask.glossary.conditionalYes'
                    : 'executionTask.glossary.conditionalNo',
                ),
              width: 150,
            },
          ]}
        />
      </SpaceBetween>
    </ExpandableSection>
  );
};

export default ExecutionTaskGlossary;
