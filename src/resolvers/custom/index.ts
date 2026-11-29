/**
 * Custom resolvers for backend-legacy
 * These resolvers extend the auto-generated TypeGraphQL Prisma resolvers
 * with custom aggregation queries and business logic
 */

export { OptionsGreeksHistoryCustomResolver } from './OptionsGreeksHistoryCustomResolver';
export {
  BrokerageAccountCredentialStatusResolver,
  hasStoredApiCredentials,
} from './BrokerageAccountCredentialStatusResolver';
export { OptionsGreeksHistorySystemSummary } from './OptionsGreeksHistorySystemSummary';
export {
  TradingSettingsResolver,
  TradingSettings,
  TradingSettingsInput,
  OrgTradingDefaultsPayload,
  FundTradingOverridesPayload,
} from './TradingSettingsResolver';
export {
  AccountEquityCurveResolver,
  AccountEquityCurve,
  EquityCurvePoint,
} from './AccountEquityCurveResolver';
export {
  UserTotpResolver,
  UserTotpEnrollment,
  UserTotpResult,
  UserTotpVerification,
} from './UserTotpResolver';
export { AllocatorAccessResolver, OfficeEntity } from './AllocatorAccessResolver';
export {
  StrategyDraftResolver,
  StrategyDraftWrite,
  StrategyDraftWriteStatus,
} from './StrategyDraftResolver';
export {
  ApprovalDecisionResolver,
  DecideApprovalResult,
  DecidedApproval,
  RecordedApprovalDecision,
} from './ApprovalDecisionResolver';
