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
import UserSetupStep from './oracle-collector/UserSetupStep';
import ConnectionStep from './oracle-collector/ConnectionStep';
import PermissionCheckStep from './oracle-collector/PermissionCheckStep';
import CollectionProgressStep from './oracle-collector/CollectionProgressStep';
import ReviewImportStep from './oracle-collector/ReviewImportStep';

// ─── Types ──────────────────────────────────────────────────────────────────

interface EnvironmentInfo {
  version: string;
  instanceName: string;
  hostName: string;
  databaseName: string;
  isCdb: boolean;
  isRac: boolean;
  nodeCount: number;
  hasAwr: boolean;
  awrRetentionDays: number | null;
  pdbs: Array<{ name: string; conId: number; openMode: string }>;
}

interface PermissionEntry {
  view: string;
  purpose: string;
  required: boolean;
  granted: boolean;
}

type UserScope = 'pdb' | 'cdb';

interface WizardState {
  activeStep: number;
  host: string;
  port: number;
  connectType: 'SID' | 'SERVICE_NAME';
  connectValue: string;
  username: string;
  password: string;
  userScope: UserScope;
  userSetupCompleted: boolean;
  connectionId: string | null;
  connectionTested: boolean;
  oracleVersion: '11g' | '12c+';
  skipPdbDiscovery: boolean;
  environment: EnvironmentInfo | null;
  permissions: PermissionEntry[] | null;
  allRequiredGranted: boolean;
  collectionToken: string | null;
  collectionCompleted: boolean;
  collectedCsv: CollectionCsv | null;
  collectedCsvError: string | null;
  clusterNameEdits: Record<string, string>;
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
          | 'host'
          | 'port'
          | 'connectType'
          | 'connectValue'
          | 'username'
          | 'password'
        >
      >;
    }
  | { type: 'SET_CONNECTION_ID'; connectionId: string }
  | { type: 'SET_CONNECTION_TESTED'; success: boolean }
  | { type: 'SET_ORACLE_VERSION'; oracleVersion: '11g' | '12c+' }
  | { type: 'SET_SKIP_PDB_DISCOVERY'; skipPdbDiscovery: boolean }
  | { type: 'SET_USER_SCOPE'; userScope: UserScope }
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
  | { type: 'SET_CLUSTER_NAME_EDIT'; dbIdentifier: string; clusterName: string }
  | { type: 'SET_TARGET_REGION'; targetRegion: RegionOption }
  | { type: 'SET_IMPORT_COMPLETED' }
  | { type: 'RESET' };

// ─── Reducer ────────────────────────────────────────────────────────────────

const INITIAL_STATE: WizardState = {
  activeStep: 0,
  host: '',
  port: 1521,
  connectType: 'SERVICE_NAME',
  connectValue: '',
  username: 'mat_collector',
  password: '',
  userScope: 'pdb',
  userSetupCompleted: false,
  connectionId: null,
  connectionTested: false,
  oracleVersion: '12c+',
  skipPdbDiscovery: false,
  environment: null,
  permissions: null,
  allRequiredGranted: false,
  collectionToken: null,
  collectionCompleted: false,
  collectedCsv: null,
  collectedCsvError: null,
  clusterNameEdits: {},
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
    case 'SET_ORACLE_VERSION':
      return { ...state, oracleVersion: action.oracleVersion };
    case 'SET_SKIP_PDB_DISCOVERY':
      return { ...state, skipPdbDiscovery: action.skipPdbDiscovery };
    case 'SET_USER_SCOPE':
      return { ...state, userScope: action.userScope };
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
    case 'SET_CLUSTER_NAME_EDIT':
      return {
        ...state,
        clusterNameEdits: {
          ...state.clusterNameEdits,
          [action.dbIdentifier]: action.clusterName,
        },
      };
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
            !!state.connectValue &&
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
          | 'host'
          | 'port'
          | 'connectType'
          | 'connectValue'
          | 'username'
          | 'password'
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

  const handleVersionChange = useCallback((oracleVersion: '11g' | '12c+') => {
    dispatch({ type: 'SET_ORACLE_VERSION', oracleVersion });
  }, []);

  const handleSkipPdbChange = useCallback((skipPdbDiscovery: boolean) => {
    dispatch({ type: 'SET_SKIP_PDB_DISCOVERY', skipPdbDiscovery });
  }, []);

  const handleUserScopeChange = useCallback((userScope: UserScope) => {
    dispatch({ type: 'SET_USER_SCOPE', userScope });
  }, []);

  const handleUserSetupCompleted = useCallback(() => {
    dispatch({ type: 'SET_USER_SETUP_COMPLETED' });
  }, []);

  const effectiveUsername = useMemo(() => {
    const name = state.username || 'mat_collector';
    if (state.userScope !== 'cdb') return name;
    const upper = name.toUpperCase();
    if (upper.startsWith('C##')) return name;
    return `C##${name}`;
  }, [state.username, state.userScope]);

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

  const handleClusterNameChange = useCallback(
    (dbIdentifier: string, clusterName: string) => {
      dispatch({ type: 'SET_CLUSTER_NAME_EDIT', dbIdentifier, clusterName });
    },
    [],
  );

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
        clusterNameEdits: state.clusterNameEdits,
      }),
      fileName: `oracle-collection-${state.collectionToken}.csv`,
      comment: `Oracle Data Collector auto-import (collection: ${state.collectionToken})`,
    });
  }, [
    importPending,
    state.collectedCsv,
    state.targetRegion,
    state.clusterNameEdits,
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
          t('oracleCollector.wizard.stepNumberLabel', { stepNumber }),
        collapsedStepsLabel: (stepNumber, stepsCount) =>
          t('oracleCollector.wizard.collapsedStepsLabel', {
            stepNumber,
            stepsCount,
          }),
        cancelButton: t('common.cancel'),
        previousButton: t('oracleCollector.wizard.previousButton'),
        nextButton: t('oracleCollector.wizard.nextButton'),
        optional: t('oracleCollector.wizard.optional'),
      }}
      submitButtonText={
        importPending
          ? t('oracleCollector.review.importButton')
          : t('oracleCollector.wizard.submitButton')
      }
      isLoadingNextStep={uploadMutation.isPending || awaitingCollectedCsv}
      onNavigate={handleNavigate}
      onCancel={onCancel}
      onSubmit={handleSubmit}
      activeStepIndex={state.activeStep}
      steps={[
        {
          title: t('oracleCollector.steps.userSetup'),
          description: t('oracleCollector.stepDescriptions.userSetup'),
          content: (
            <UserSetupStep
              host={state.host}
              port={state.port}
              connectType={state.connectType}
              connectValue={state.connectValue}
              username={state.username}
              password={state.password}
              userScope={state.userScope}
              oracleVersion={state.oracleVersion}
              userSetupCompleted={state.userSetupCompleted}
              navigationAttempted={navigationAttempted}
              onConnectionInfoChange={handleConnectionInfoChange}
              onUserScopeChange={handleUserScopeChange}
              onVersionChange={handleVersionChange}
              onUserSetupCompleted={handleUserSetupCompleted}
            />
          ),
        },
        {
          title: t('oracleCollector.steps.connection'),
          description: t('oracleCollector.stepDescriptions.connection'),
          content: (
            <ConnectionStep
              host={state.host}
              port={state.port}
              connectType={state.connectType}
              connectValue={state.connectValue}
              username={effectiveUsername}
              password={state.password}
              oracleVersion={state.oracleVersion}
              skipPdbDiscovery={state.skipPdbDiscovery}
              connectionId={state.connectionId}
              connectionTested={state.connectionTested}
              navigationAttempted={navigationAttempted}
              onConnectionInfoChange={handleConnectionInfoChange}
              onConnectionCreated={handleConnectionCreated}
              onConnectionTested={handleConnectionTested}
              onVersionChange={handleVersionChange}
              onSkipPdbChange={handleSkipPdbChange}
            />
          ),
        },
        {
          title: t('oracleCollector.steps.permissionCheck'),
          description: t('oracleCollector.stepDescriptions.permissionCheck'),
          content: (
            <PermissionCheckStep
              connectionId={state.connectionId}
              onPermissionsChecked={handlePermissionsChecked}
            />
          ),
        },
        {
          title: t('oracleCollector.steps.collection'),
          description: t('oracleCollector.stepDescriptions.collection'),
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
          title: t('oracleCollector.steps.reviewImport'),
          description: t('oracleCollector.stepDescriptions.reviewImport'),
          content: (
            <ReviewImportStep
              engineUrl={engineUrl}
              collectionToken={state.collectionToken}
              collectedCsv={state.collectedCsv}
              collectedCsvError={state.collectedCsvError}
              clusterNameEdits={state.clusterNameEdits}
              targetRegion={state.targetRegion}
              importCompleted={state.importCompleted}
              importError={uploadMutation.error?.message ?? null}
              importWarnings={uploadMutation.data?.warnings ?? null}
              onCollectedCsvLoaded={handleCollectedCsvLoaded}
              onCollectedCsvError={handleCollectedCsvError}
              onClusterNameChange={handleClusterNameChange}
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

interface OracleCollectorWizardProps {
  token: string;
  engineUrl: string;
  migrationId: string;
  onComplete: () => void;
  onCancel: () => void;
}

const OracleCollectorWizard: React.FC<OracleCollectorWizardProps> = (props) => {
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

export default OracleCollectorWizard;
