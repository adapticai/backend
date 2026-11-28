/**
 * Middleware Index
 *
 * Provides GraphQL mutation input validation, audit logging,
 * soft-delete handling, and authentication middleware.
 */

// Export validation functions
export {
  validatePercentage,
  validatePositiveNumber,
  validateEmail,
  validateUrl,
  validateNonEmpty,
  validateConfidenceScore,
  validateFields,
  ValidationError,
  ValidationErrorDetail,
} from './input-validator';

// Export GraphQL validation plugin
export {
  createValidationPlugin,
  resolveValidationMode,
  ValidationMode,
  VALIDATION_MODE_ENV_VAR,
  BOUNDED_PERCENTAGE_FIELDS,
  REQUIRED_NON_EMPTY_STRING_FIELDS,
  POSITIVE_NUMBER_FIELDS,
  VALIDATION_RULES,
} from './graphql-validation-plugin';

// Export authentication middleware
export { authMiddleware, AuthenticatedRequest } from './auth';

// Export audit logging plugin
export {
  createAuditLogPlugin,
  parseMutationOperation,
  extractUserId,
  extractRecordId,
  extractChangedFields,
} from './audit-logger';

// Export the audit entry's organisation and investor resolution
export { resolveAuditTenancy, tenancyColumnsOf, modelsWithoutOrganization } from './audit-record-tenancy';

// Export the typed refusals for the approval and dealing invariants
export { createDecisionInvariantErrorsMiddleware, decisionInvariantOf } from './decision-invariant-errors';

// Export AuditLog write redaction (applied to the server's Prisma client by
// `withClientGuards` in src/prismaClient.ts)
export {
  withAuditLogWriteRedaction,
  redactAuditLogWriteArgs,
  ROW_PAYLOAD_ARGS,
} from './audit-log-write-redaction';

// Export soft-delete utilities
export {
  SOFT_DELETE_MODELS,
  softDeleteFilter,
  deletedOnlyFilter,
  isSoftDeleteModel,
  softDeleteRecord,
  restoreRecord,
  hardDelete,
} from './soft-delete';

// Export example validators for reference
export { CustomValidators } from './validation-examples';
