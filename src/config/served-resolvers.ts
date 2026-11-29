import type { BuildSchemaOptions } from 'type-graphql';

import { resolvers } from '../generated/typegraphql-prisma';
import { withoutServerOnlyResolvers } from './server-only-models';
import {
  AccountEquityCurveResolver,
  AllocatorAccessResolver,
  ApprovalDecisionResolver,
  BrokerageAccountCredentialStatusResolver,
  OptionsGreeksHistoryCustomResolver,
  StrategyDraftResolver,
  TradingSettingsResolver,
  UserTotpResolver,
} from '../resolvers/custom';

/**
 * The hand-written resolvers the served schema adds to the generated ones.
 * This list is the single registration point: `src/server.ts` builds the
 * production schema from it, and the served-schema test harnesses build
 * theirs from the same list, so removing a resolver here is visible to the
 * tests that exercise it rather than only to a grep of the server.
 */
export const CUSTOM_RESOLVERS = [
  OptionsGreeksHistoryCustomResolver,
  TradingSettingsResolver,
  BrokerageAccountCredentialStatusResolver,
  AccountEquityCurveResolver,
  UserTotpResolver,
  StrategyDraftResolver,
  AllocatorAccessResolver,
  ApprovalDecisionResolver,
] as const;

/**
 * Every resolver the production schema is built from: the generated
 * resolvers without the server-only models' (see `server-only-models.ts`),
 * then {@link CUSTOM_RESOLVERS}.
 *
 * @returns The `resolvers` option for `buildSchema`.
 */
export function servedResolvers(): BuildSchemaOptions['resolvers'] {
  return [...withoutServerOnlyResolvers(resolvers), ...CUSTOM_RESOLVERS];
}
