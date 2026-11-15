/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DatabaseAssessmentError } from '../types';

/**
 * Custom error class for Oracle assessment workflow errors with error codes
 */
export class OracleAssessmentError extends DatabaseAssessmentError {
  name = 'OracleAssessmentError';
}

// Error codes for version upgrade phase
export const VERSION_UPGRADE_ERRORS = {
  COTS_VERSION_INCOMPATIBLE: 'VERSION_UPGRADE_COTS_VERSION_INCOMPATIBLE',
  MINIMUM_VERSION_INCOMPATIBLE: 'VERSION_UPGRADE_MINIMUM_VERSION_INCOMPATIBLE',
} as const;

// Error codes for target selection phase
export const TARGET_SELECTION_ERRORS = {
  LICENSE_INCLUDED_VCPU_LIMIT:
    'TARGET_SELECTION_LICENSE_INCLUDED_VCPU_LIMIT_EXCEEDED',
  CONTACT_SPECIALIST_RAC: 'TARGET_SELECTION_CONTACT_SPECIALIST_RAC_EXADATA',
  CONTACT_SPECIALIST_EC2: 'TARGET_SELECTION_CONTACT_SPECIALIST_EC2',
} as const;

// Error codes for sizing phase
export const SIZING_ERRORS = {
  STORAGE_TYPE_NOT_FOUND: 'SIZING_STORAGE_TYPE_NOT_FOUND',
  STORAGE_EXCEEDS_LIMIT: 'SIZING_STORAGE_EXCEEDS_LIMIT',
  NO_INSTANCE_FOUND: 'SIZING_NO_MATCHING_INSTANCE_FOUND',
} as const;

// Error codes for edition downgrade phase
export const EDITION_DOWNGRADE_ERRORS = {
  INSTANCE_EXCEEDS_SE_LIMIT:
    'EDITION_DOWNGRADE_INSTANCE_EXCEEDS_STANDARD_EDITION_LIMIT',
  ENTERPRISE_FEATURE_IN_USE: 'EDITION_DOWNGRADE_ENTERPRISE_ONLY_FEATURE_IN_USE',
  READ_REPLICA_REQUIRES_EE:
    'EDITION_DOWNGRADE_READ_REPLICA_REQUIRES_ENTERPRISE_EDITION',
} as const;

// Error codes for migration decision phase
export const MIGRATION_DECISION_ERRORS = {
  NO_METHOD_FOUND: 'MIGRATION_DECISION_NO_SUITABLE_METHOD_FOUND',
} as const;

/**
 * Union type of all possible assessment error codes.
 */
export type AssessmentErrorCode =
  | (typeof VERSION_UPGRADE_ERRORS)[keyof typeof VERSION_UPGRADE_ERRORS]
  | (typeof TARGET_SELECTION_ERRORS)[keyof typeof TARGET_SELECTION_ERRORS]
  | (typeof SIZING_ERRORS)[keyof typeof SIZING_ERRORS]
  | (typeof EDITION_DOWNGRADE_ERRORS)[keyof typeof EDITION_DOWNGRADE_ERRORS]
  | (typeof MIGRATION_DECISION_ERRORS)[keyof typeof MIGRATION_DECISION_ERRORS];
