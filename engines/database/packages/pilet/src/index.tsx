/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { PiletApi } from 'piral-shell';
import i18nInstance from '@mat/i18n-instance';
import { initPiletI18n } from './i18n';
import Discovery from './Discovery';
import ReviewInventory from './ReviewInventory';
import Assessment from './Assessment';
import ReviewAssessment from './ReviewAssessment';
import ReviewAssessmentIssues from './ReviewAssessmentIssues';
import ConfigureExecutionSettings from './ConfigureExecutionSettings';
import GenerateIac from './GenerateIac';
import ReviewRefineIac from './ReviewRefineIac';
import DeployInfrastructure from './DeployInfrastructure';
import DataMigration from './DataMigration';
import TestValidate from './TestValidate';
import MigrationOverview from './MigrationOverview';
import {
  EXECUTION_TASK_DESCRIPTORS,
  executionTaskSlot,
} from './execution-task-descriptors';
import { createExecutionAsyncTaskExtension } from './ExecutionAsyncTask';
import { createExecutionUserTaskExtension } from './ExecutionUserTask';

export const setup = (app: PiletApi) => {
  const piletLink = (app.meta as { link?: string }).link ?? '';
  // Derive the engine base URL by stripping the trailing /.mat/pilet.js from the
  // pilet link. Using only .origin would lose the Traefik path prefix
  // (e.g. /registered-engines/<id>) and cause locale fetches to 404.
  const piletBaseUrl = piletLink
    ? piletLink.replace(/\/.mat\/pilet\.js$/, '')
    : '';
  initPiletI18n(i18nInstance, piletBaseUrl);

  // Register the migration-level overview extension (no task token — migration-wide view)
  app.registerExtension('mat-database:migration-overview', MigrationOverview);

  // Register the discovery user task extension
  app.registerExtension('mat-database:discovery', Discovery);

  // Register the review-inventory user task extension
  app.registerExtension('mat-database:review-inventory', ReviewInventory);

  // Register the assessment async task extension
  app.registerExtension('mat-database:assessment', Assessment);

  // Register the review-assessment user task extension (review recommendations)
  app.registerExtension('mat-database:review-assessment', ReviewAssessment);

  // Register the review-assessment-issues user task extension
  app.registerExtension(
    'mat-database:review-assessment-issues',
    ReviewAssessmentIssues,
  );

  // Register the configure-execution-settings user task extension
  // (per-database execution settings, after review-assessment)
  app.registerExtension(
    'mat-database:configure-execution-settings',
    ConfigureExecutionSettings,
  );

  // Register the generate-iac async task extension
  app.registerExtension('mat-database:generate-iac', GenerateIac);

  // Register the review-refine-iac user task extension
  app.registerExtension('mat-database:review-refine-iac', ReviewRefineIac);

  // Register the deploy-infrastructure user task extension
  app.registerExtension(
    'mat-database:deploy-infrastructure',
    DeployInfrastructure,
  );

  // Register the data-migration user task extension
  app.registerExtension('mat-database:data-migration', DataMigration);

  // Register the test-validate user task extension
  app.registerExtension('mat-database:test-validate', TestValidate);

  // Register the 20 execution sub-process tasks (DMS integration
  // design §5.0). These are registered from a table rather than one call each
  // because all 20 are instantiations of the same two engine-side factories:
  // the only per-task differences are the guidance markdown (served by the
  // engine) and the extra inputs named in the descriptor. Registering them
  // individually is how the previous 20 slots came to be advertised by
  // /.mat/tasks with nothing rendering behind them.
  for (const descriptor of EXECUTION_TASK_DESCRIPTORS) {
    app.registerExtension(
      executionTaskSlot(descriptor.name),
      descriptor.type === 'async'
        ? createExecutionAsyncTaskExtension(descriptor)
        : createExecutionUserTaskExtension(descriptor),
    );
  }
};
