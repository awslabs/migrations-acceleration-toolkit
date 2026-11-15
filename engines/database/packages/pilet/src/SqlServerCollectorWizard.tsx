/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useReducer, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from '@tanstack/react-query';
import Wizard from '@cloudscape-design/components/wizard';
import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import {
  AWS_REGIONS,
  buildImportCsv,
  type CollectionCsv,
  type RegionOption,
} from './collector-csv';
import UserSetupStep from './sqlserver-collector/UserSetupStep';
import ConnectionStep from './sqlserver-collector/ConnectionStep';
import PermissionCheckStep from './sqlserver-collector/PermissionCheckStep';
import CollectionProgressStep from './sqlserver-collector/CollectionProgressStep';
import ReviewImportStep from './sqlserver-collector/ReviewImportStep';

// ─── Types ──────────────────────────────────────────────────────────────────

interface EnvironmentInfo {
  version: string;
  productLevel: string;
  edition: string;
  engineEdition: number;
  instanceName: string;
  hostName: string;
  isClustered: boolean;
  isHadrEnabled: boolean;
  databaseCount: number;
  databases: Array<{ name: string; state: string; sizeMb: number }>;
}

interface PermissionEntry {
  view: string;
  purpose: string;
  required: boolean;
  granted: boolean;
}

interface WizardState {
  activeStep: number;
  host: string;
  port: number;
  instanceName: string;
  username: string;
  password: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  userSetupCompleted: boolean;
  connectionId: string | null;
  connectionTested: boolean;
  environment: EnvironmentInfo | null;
  permissions: PermissionEntry[] | null;
  allRequiredGranted: boolean;
  collectionToken: string | null;
  collectionCompleted: boolean;
  collectedCsv: CollectionCsv | null;
  collectedCsvError: string | null;
  targetRegion: RegionOption;
  importCompleted: boolean;
}

type WizardAction =
  | { type: 'SET_STEP'; step: number }
  | {
      type: 'SET_CONNECTION_INFO';
      payload: Partial<
        Pick<
          WizardState,
          'host' | 'port' | 'instanceName' | 'username' | 'password'
        >
      >;
    }
  | { type: 'SET_CONNECTION_ID'; connectionId: string }
  | { type: 'SET_CONNECTION_TESTED'; success: boolean }
  | { type: 'SET_ENCRYPT'; encrypt: boolean }
  | { type: 'SET_TRUST_SERVER_CERTIFICATE'; trust: boolean }
  | { type: 'SET_USER_SETUP_COMPLETED' }
  | {
      type: 'SET_PERMISSIONS_RESULT';
      environment: EnvironmentInfo;
      permissions: PermissionEntry[];
      allRequiredGranted: boolean;
    }
  | { type: 'SET_COLLECTION_TOKEN'; collectionToken: string }
  | { type: 'SET_COLLECTION_COMPLETED' }
  | { type: 'SET_COLLECTED_CSV'; collectedCsv: CollectionCsv }
  | { type: 'SET_COLLECTED_CSV_ERROR'; collectedCsvError: string }
  | { type: 'SET_TARGET_REGION'; targetRegion: RegionOption }
  | { type: 'SET_IMPORT_COMPLETED' }
  | { type: 'RESET' };

// ─── Reducer ────────────────────────────────────────────────────────────────

const INITIAL_STATE: WizardState = {
  activeStep: 0,
  host: '',
  port: 1433,
  instanceName: '',
  username: 'mat_collector',
  password: '',
  encrypt: true,
  trustServerCertificate: true,
  userSetupCompleted: false,
  connectionId: null,
  connectionTested: false,
  environment: null,
  permissions: null,
  allRequiredGranted: false,
  collectionToken: null,
  collectionCompleted: false,
  collectedCsv: null,
  collectedCsvError: null,
  targetRegion: AWS_REGIONS[0],
  importCompleted: false,
};

function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case 'SET_STEP':
      return { ...state, activeStep: action.step };
    case 'SET_CONNECTION_INFO':
      return { ...state, ...action.payload };
    case 'SET_CONNECTION_ID':
      return { ...state, connectionId: action.connectionId };
    case 'SET_CONNECTION_TESTED':
      return { ...state, connectionTested: action.success };
    case 'SET_ENCRYPT':
      return { ...state, encrypt: action.encrypt };
    case 'SET_TRUST_SERVER_CERTIFICATE':
      return { ...state, trustServerCertificate: action.trust };
    case 'SET_USER_SETUP_COMPLETED':
      return { ...state, userSetupCompleted: true };
    case 'SET_PERMISSIONS_RESULT':
      return {
        ...state,
        environment: action.environment,
        permissions: action.permissions,
        allRequiredGranted: action.allRequiredGranted,
      };
    case 'SET_COLLECTION_TOKEN':
      return { ...state, collectionToken: action.collectionToken };
    case 'SET_COLLECTION_COMPLETED':
      return { ...state, collectionCompleted: true };
    case 'SET_COLLECTED_CSV':
      return { ...state, collectedCsv: action.collectedCsv };
    case 'SET_COLLECTED_CSV_ERROR':
      return { ...state, collectedCsvError: action.collectedCsvError };
    case 'SET_TARGET_REGION':
      return { ...state, targetRegion: action.targetRegion };
    case 'SET_IMPORT_COMPLETED':
      return { ...state, importCompleted: true };
    case 'RESET':
      return { ...INITIAL_STATE };
    default:
      return state;
  }
}

// ─── Wizard Content ─────────────────────────────────────────────────────────

interface WizardContentProps {
  token: string;
  engineUrl: string;
  migrationId: string;
  onComplete: () => void;
  onCancel: () => void;
}

const WizardContent: React.FC<WizardContentProps> = ({
  token,
  engineUrl,
  migrationId,
  onComplete,
  onCancel,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const [state, dispatch] = useReducer(wizardReducer, INITIAL_STATE);
  const [navigationAttempted, setNavigationAttempted] = useState(false);

  const uploadMutation = useMutation(
    api.discovery.uploadCsv.mutationOptions({
      onSuccess: () => dispatch({ type: 'SET_IMPORT_COMPLETED' }),
    }),
  );

  // ─── Step completion checks ───────────────────────────────────────────────

  const isStepComplete = useCallback(
    (stepIndex: number): boolean => {
      switch (stepIndex) {
        case 0:
          return (
            !!state.host &&
            !!state.username &&
            !!state.password &&
            state.userSetupCompleted
          );
        case 1:
          return !!state.connectionId && state.connectionTested;
        case 2:
          return state.allRequiredGranted;
        case 3:
          return state.collectionCompleted;
        case 4:
          return true;
        default:
          return false;
      }
    },
    [state],
  );

  // ─── Navigation handler ───────────────────────────────────────────────────

  const handleNavigate = useCallback(
    ({
      detail,
    }: {
      detail: { requestedStepIndex: number; reason: string };
    }) => {
      const { requestedStepIndex } = detail;

      // Backward navigation is always allowed
      if (requestedStepIndex < state.activeStep) {
        dispatch({ type: 'SET_STEP', step: requestedStepIndex });
        return;
      }

      // Forward: validate all steps up to the target
      for (let i = state.activeStep; i < requestedStepIndex; i++) {
        if (!isStepComplete(i)) {
          setNavigationAttempted(true);
          return;
        }
      }

      setNavigationAttempted(false);
      dispatch({ type: 'SET_STEP', step: requestedStepIndex });
    },
    [state.activeStep, isStepComplete],
  );

  // ─── Dispatch callbacks ───────────────────────────────────────────────────

  const handleConnectionInfoChange = useCallback(
    (
      info: Partial<
        Pick<
          WizardState,
          'host' | 'port' | 'instanceName' | 'username' | 'password'
        >
      >,
    ) => {
      dispatch({ type: 'SET_CONNECTION_INFO', payload: info });
    },
    [],
  );

  const handleConnectionCreated = useCallback((connectionId: string) => {
    dispatch({ type: 'SET_CONNECTION_ID', connectionId });
  }, []);

  const handleConnectionTested = useCallback((success: boolean) => {
    dispatch({ type: 'SET_CONNECTION_TESTED', success });
  }, []);

  const handleEncryptChange = useCallback((encrypt: boolean) => {
    dispatch({ type: 'SET_ENCRYPT', encrypt });
  }, []);

  const handleTrustServerCertificateChange = useCallback((trust: boolean) => {
    dispatch({ type: 'SET_TRUST_SERVER_CERTIFICATE', trust });
  }, []);

  const handleUserSetupCompleted = useCallback(() => {
    dispatch({ type: 'SET_USER_SETUP_COMPLETED' });
  }, []);

  const handlePermissionsChecked = useCallback(
    (
      environment: EnvironmentInfo,
      permissions: PermissionEntry[],
      allRequiredGranted: boolean,
    ) => {
      dispatch({
        type: 'SET_PERMISSIONS_RESULT',
        environment,
        permissions,
        allRequiredGranted,
      });
    },
    [],
  );

  const handleCollectionTokenSet = useCallback((collectionToken: string) => {
    dispatch({ type: 'SET_COLLECTION_TOKEN', collectionToken });
  }, []);

  const handleCollectionCompleted = useCallback(() => {
    dispatch({ type: 'SET_COLLECTION_COMPLETED' });
  }, []);

  const handleCollectAgain = useCallback(() => {
    dispatch({ type: 'RESET' });
  }, []);

  const handleCollectedCsvLoaded = useCallback(
    (collectedCsv: CollectionCsv) => {
      dispatch({ type: 'SET_COLLECTED_CSV', collectedCsv });
    },
    [],
  );

  const handleCollectedCsvError = useCallback((collectedCsvError: string) => {
    dispatch({ type: 'SET_COLLECTED_CSV_ERROR', collectedCsvError });
  }, []);

  const handleTargetRegionChange = useCallback((targetRegion: RegionOption) => {
    dispatch({ type: 'SET_TARGET_REGION', targetRegion });
  }, []);

  // ─── Import / submit ──────────────────────────────────────────────────────

  // The review step's footer button is the only import trigger, so finishing
  // the wizard imports the collected records first and only navigates away
  // once they are in the Discovery inventory.
  const importPending =
    state.activeStep === 4 &&
    !state.importCompleted &&
    !!state.collectedCsv &&
    state.collectedCsv.rows.length > 0;

  // Keep the footer button busy until the collected CSV has arrived, otherwise
  // it would read "Done" and finish without importing anything. A download
  // failure releases it so the user is not trapped on the step.
  const awaitingCollectedCsv =
    state.activeStep === 4 &&
    state.collectionCompleted &&
    !state.collectedCsv &&
    !state.collectedCsvError;

  const handleSubmit = useCallback(() => {
    if (!importPending || !state.collectedCsv) {
      onComplete();
      return;
    }

    uploadMutation.mutate({
      token,
      csvContent: buildImportCsv({
        csv: state.collectedCsv,
        targetRegion: state.targetRegion.value,
      }),
      fileName: `sqlserver-collection-${state.collectionToken}.csv`,
      comment: `SQL Server Data Collector auto-import (collection: ${state.collectionToken})`,
    });
  }, [
    importPending,
    state.collectedCsv,
    state.targetRegion,
    state.collectionToken,
    token,
    uploadMutation,
    onComplete,
  ]);

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <Wizard
      i18nStrings={{
        stepNumberLabel: (stepNumber) =>
          t('sqlServerCollector.wizard.stepNumberLabel', { stepNumber }),
        collapsedStepsLabel: (stepNumber, stepsCount) =>
          t('sqlServerCollector.wizard.collapsedStepsLabel', {
            stepNumber,
            stepsCount,
          }),
        cancelButton: t('common.cancel'),
        previousButton: t('sqlServerCollector.wizard.previousButton'),
        nextButton: t('sqlServerCollector.wizard.nextButton'),
        optional: t('sqlServerCollector.wizard.optional'),
      }}
      submitButtonText={
        importPending
          ? t('sqlServerCollector.review.importButton')
          : t('sqlServerCollector.wizard.submitButton')
      }
      isLoadingNextStep={uploadMutation.isPending || awaitingCollectedCsv}
      onNavigate={handleNavigate}
      onCancel={onCancel}
      onSubmit={handleSubmit}
      activeStepIndex={state.activeStep}
      steps={[
        {
          title: t('sqlServerCollector.steps.userSetup'),
          description: t('sqlServerCollector.stepDescriptions.userSetup'),
          content: (
            <UserSetupStep
              host={state.host}
              port={state.port}
              instanceName={state.instanceName}
              username={state.username}
              password={state.password}
              userSetupCompleted={state.userSetupCompleted}
              navigationAttempted={navigationAttempted}
              onConnectionInfoChange={handleConnectionInfoChange}
              onUserSetupCompleted={handleUserSetupCompleted}
            />
          ),
        },
        {
          title: t('sqlServerCollector.steps.connection'),
          description: t('sqlServerCollector.stepDescriptions.connection'),
          content: (
            <ConnectionStep
              host={state.host}
              port={state.port}
              instanceName={state.instanceName}
              username={state.username}
              password={state.password}
              encrypt={state.encrypt}
              trustServerCertificate={state.trustServerCertificate}
              connectionId={state.connectionId}
              connectionTested={state.connectionTested}
              navigationAttempted={navigationAttempted}
              onConnectionInfoChange={handleConnectionInfoChange}
              onConnectionCreated={handleConnectionCreated}
              onConnectionTested={handleConnectionTested}
              onEncryptChange={handleEncryptChange}
              onTrustServerCertificateChange={
                handleTrustServerCertificateChange
              }
            />
          ),
        },
        {
          title: t('sqlServerCollector.steps.permissionCheck'),
          description: t('sqlServerCollector.stepDescriptions.permissionCheck'),
          content: (
            <PermissionCheckStep
              connectionId={state.connectionId}
              onPermissionsChecked={handlePermissionsChecked}
            />
          ),
        },
        {
          title: t('sqlServerCollector.steps.collection'),
          description: t('sqlServerCollector.stepDescriptions.collection'),
          content: (
            <CollectionProgressStep
              engineUrl={engineUrl}
              migrationId={migrationId}
              connectionId={state.connectionId}
              collectionToken={state.collectionToken}
              onCollectionTokenSet={handleCollectionTokenSet}
              onCollectionCompleted={handleCollectionCompleted}
            />
          ),
        },
        {
          title: t('sqlServerCollector.steps.reviewImport'),
          description: t('sqlServerCollector.stepDescriptions.reviewImport'),
          content: (
            <ReviewImportStep
              engineUrl={engineUrl}
              collectionToken={state.collectionToken}
              collectedCsv={state.collectedCsv}
              collectedCsvError={state.collectedCsvError}
              targetRegion={state.targetRegion}
              importCompleted={state.importCompleted}
              importError={uploadMutation.error?.message ?? null}
              importWarnings={uploadMutation.data?.warnings ?? null}
              onCollectedCsvLoaded={handleCollectedCsvLoaded}
              onCollectedCsvError={handleCollectedCsvError}
              onTargetRegionChange={handleTargetRegionChange}
              onCollectAgain={handleCollectAgain}
            />
          ),
        },
      ]}
    />
  );
};

// ─── Outer wrapper with providers ───────────────────────────────────────────

interface SqlServerCollectorWizardProps {
  token: string;
  engineUrl: string;
  migrationId: string;
  onComplete: () => void;
  onCancel: () => void;
}

const SqlServerCollectorWizard: React.FC<SqlServerCollectorWizardProps> = (
  props,
) => {
  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(props.engineUrl),
    [props.engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineDatabaseApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <WizardContent {...props} />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default SqlServerCollectorWizard;
