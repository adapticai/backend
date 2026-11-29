/**
 * Row-level tenancy scoping — pure domain logic (SP2-G7 / SOC2 hardening).
 *
 * The auto-generated typegraphql-prisma CRUD resolvers expose the org → fund →
 * brokerageAccount tenancy graph (and the notification pipeline) to ANY
 * authenticated principal with a caller-supplied `where` clause. App-side
 * authorization (platform `fund-authorization.ts`) does not protect direct
 * GraphQL calls, so a user-scoped JWT can read/mutate another org's rows.
 *
 * This module contains the transport-agnostic decision logic used by the
 * TypeGraphQL global middleware in `src/middleware/tenancy-scoping.ts`:
 *
 *   - {@link resolveEntitlement} — turns a `userId` into the set of org and
 *     fund ids the caller is entitled to, by reading their OrgMembership and
 *     FundAssignment rows.
 *   - {@link classifyGovernedField} — maps a generated resolver field name
 *     (e.g. `funds`, `updateOneBrokerageAccount`) to the governed model and
 *     operation kind, or `null` for anything not tenancy-governed.
 *   - {@link buildScopeWhere} — the Prisma `where` fragment restricting a read
 *     to entitled rows.
 *   - {@link injectScopeWhere} — AND-composes the scope fragment onto a
 *     caller-supplied `where`, preserving any top-level unique selector so
 *     `findUnique`/`update`/`delete` keep working (Prisma extendedWhereUnique).
 *   - {@link dataInScope} — whether a create/upsert payload lands in an
 *     entitled tenant.
 *   - {@link evaluateAccess} — the shadow/enforce decision for one operation.
 *
 * By design this module imports nothing from `graphql`, `type-graphql`, or
 * `@apollo/server`; it is a pure function library the middleware wires into the
 * request lifecycle. Service (`SERVER_AUTH_TOKEN`) and admin principals are
 * NEVER passed here — the middleware bypasses them before this code runs — so
 * the engine's server-to-server `adaptic.*` traffic is never scoped.
 */

import { approvalReadWhere, NO_APPROVAL_SCOPE, type ApprovalReadScope } from './approval-scope';
import {
  activeAuditorGrantWhere,
  activeRoleAssignmentWhere,
  isAuditorGrantActive,
  resolveEntityScope,
  withGrantedEntities,
  type EntityScope,
  type EntityScopeColumns,
} from './allocator-access';

// -----------------------------------------------------------------------------
// Modes
// -----------------------------------------------------------------------------

/**
 * Operating mode for row-level tenancy scoping, mirroring the engine WS
 * channel-auth shadow→enforce rollout:
 *
 *   - `off`     — no-op; the middleware returns immediately.
 *   - `shadow`  — execute the query UNCHANGED, but log + count every access
 *                 that `enforce` WOULD restrict or deny. Used to prove the
 *                 engine service path and every legitimate platform query is
 *                 never caught before flipping to `enforce`.
 *   - `enforce` — inject the scoping predicate on reads and deny cross-tenant
 *                 create/upsert with a clear `FORBIDDEN` GraphQL error.
 */
export type TenancyScopingMode = 'off' | 'shadow' | 'enforce';

/** Default mode when `TENANCY_SCOPING_MODE` is unset or unrecognised. */
export const DEFAULT_TENANCY_SCOPING_MODE: TenancyScopingMode = 'shadow';

/**
 * Resolve the current scoping mode from `TENANCY_SCOPING_MODE`. Read fresh on
 * each call (cheap env read) so the mode can be flipped operationally without a
 * process restart — the same pattern the engine uses to graduate a shadowed
 * guard to enforcement. Unknown values fall back to the safe default (shadow),
 * which never changes query behaviour.
 *
 * @param env - Environment source (defaults to `process.env`); injectable for tests.
 * @returns The resolved {@link TenancyScopingMode}.
 */
export function getTenancyScopingMode(
  env: Record<string, string | undefined> = process.env
): TenancyScopingMode {
  const raw = (env.TENANCY_SCOPING_MODE ?? '').trim().toLowerCase();
  if (raw === 'off' || raw === 'shadow' || raw === 'enforce') {
    return raw;
  }
  return DEFAULT_TENANCY_SCOPING_MODE;
}

// -----------------------------------------------------------------------------
// Governed models + field classification
// -----------------------------------------------------------------------------

/**
 * The trading-desk models. They are tenancy-governed like the models above
 * them, and additionally ALWAYS enforced (see {@link ALWAYS_ENFORCED_MODELS}).
 *
 * Ownership: Follow, PushSubscription and UserTotp belong to a user
 * (`userId`); AdaConversation belongs to its author and is readable by the
 * fund's members only when `sharedWithOrg`; AdaMessage inherits its
 * conversation's scope; DeskDecision and AutoFollowRule belong to a fund;
 * FeatureFlagOverride belongs to a user or an organization.
 */
export const DESK_MODELS = [
  'Follow',
  'AutoFollowRule',
  'PushSubscription',
  'AdaConversation',
  'AdaMessage',
  'UserTotp',
  'DeskDecision',
  'FeatureFlagOverride',
] as const;

/**
 * The models born in Wave 3 of the Manager and Allocator programmes: one
 * approvals queue (`Approval`, its `ApprovalDecision` rows) and a fund's
 * dealing state (`FundDealingState`, `HolderFreeze`). They have never been
 * served unscoped, so they are read-scoped in every mode, an unauthenticated
 * read is refused, and every generated write is the service's
 * (`service_only`, enforced in every mode by the mutation guard).
 *
 * - An approval is read in its organisation, in a workspace the reader holds
 *   there ({@link ApprovalReadScope}); its decisions through it.
 * - A dealing state and a holder freeze are read by the members of the
 *   fund's organisation.
 */
export const ORGANISATION_DECISION_MODELS = ['Approval', 'ApprovalDecision', 'FundDealingState', 'HolderFreeze'] as const;

/**
 * The fund records born in Wave 4 (AG-12, AG-19, GAP-MO-FND-05): a fund's
 * share classes (`ShareClass`) and every version of its dealing terms
 * (`FundTermsVersion`). Like the Wave 3 models they have never been served
 * unscoped, so they are read-scoped in every mode, an unauthenticated read is
 * refused, and every generated write is the service's (`service_only`,
 * enforced in every mode). A row is read by the members of its fund's
 * organisation and by the holders of an in-force workspace role there
 * ({@link ROLE_READABLE_MODELS}); an assignment to the fund alone reads none.
 */
export const FUND_RECORD_MODELS = ['ShareClass', 'FundTermsVersion'] as const;

/**
 * The register models born in Wave 4 (AG-11): an entity's holder account on
 * a fund's register (`HolderAccount`). An account is one of an entity's
 * records, so it is read under the investor rule ({@link INVESTOR_RECORD_MODELS}):
 * within the reader's entity scope in the owning office (a member's, or an
 * active auditor grant's `entityIds`), or by the members of the manager whose
 * register the entity is on, from every root, relation and count. It was
 * born after the guard, so its generated writes are the service's in every
 * mode.
 */
export const REGISTER_MODELS = ['HolderAccount'] as const;

/**
 * An allocator office's policy and authority, born in Wave 4 (AG-15,
 * AG-16): the typed policy of a RISK_POLICY mandate version
 * (`PolicyVersion`, `PolicyAllocationRange`), the rules of an
 * APPROVAL_MATRIX one (`ApprovalMatrixRule`) and absences with their
 * delegation (`Absence`), and its allocation pause (`OfficePause`, AG-37).
 * Read only by the office's allocator roles and
 * auditors (`src/auth/office-governance-scope.ts`), in every mode; an
 * unauthenticated read is refused; every generated write is the service's.
 */
/**
 * An allocator office's own records about its entities, born in Wave 4
 * (AG-18, AG-32): allocation proposals (`Proposal`) and cash balances
 * (`CashBalance`). Each names its office and, when
 * it concerns one, an entity, by column (no relation, so no `_count` reaches
 * it from another root). A row is read within the reader's entity scope in
 * the office ({@link OfficeScope}): every row of an office where they see all
 * entities, otherwise only the rows of the entities they see; a row naming no
 * entity only by those who see all. In every mode; an unauthenticated read
 * is refused; writes are the service's.
 */
export const OFFICE_ENTITY_RECORD_MODELS = ['Proposal', 'CashBalance'] as const;

export const OFFICE_GOVERNANCE_MODELS = ['PolicyVersion', 'PolicyAllocationRange', 'ApprovalMatrixRule', 'Absence', 'OfficePause'] as const;

/**
 * Models scoped on READ only: the middleware classifies their read fields and
 * none of their writes.
 *
 * `Strategy` holds two kinds of row. A SYSTEM strategy (`kind` NULL) is the
 * platform's catalog and stays readable as it always was. An authored
 * strategy (`kind` set, written by the strategy builder) belongs to one fund
 * (`fundId`) and is readable only by that fund's members, so a draft never
 * reaches a person outside the fund it was written in.
 *
 * Writes are decided elsewhere, and more narrowly: every generated `Strategy`
 * mutation is `service_only` for a user in the mutation guard, and the draft
 * mutations hold the author and the fund themselves
 * (`src/resolvers/custom/strategy-draft-service.ts`, through
 * {@link buildWriteScopeWhere}). The model is kept out of
 * {@link GOVERNED_MODELS} on purpose: that list also gives each model a
 * user-write rule (`tenant_scoped`, or `membership_authority` for the
 * entitlement rows; `src/auth/mutation-authorization.ts`),
 * which would make the generated `Strategy` writes user-writable.
 *
 * Scoped in every mode ({@link ALWAYS_ENFORCED_MODELS}): the predicate leaves
 * every SYSTEM row exactly as readable as before, so a staged rollout has no
 * existing reader to protect, and holding it in shadow would serve every
 * fund's drafts to any signed-in user.
 *
 * The access models ({@link ACCESS_MODELS}) are read-scoped for the same
 * reason they are kept out of {@link GOVERNED_MODELS}: they grant authority,
 * so no user writes them through the generated mutations (they stay
 * `service_only`), and a member reads only their own organization's rows.
 *
 * `Investor` holds two kinds of row too. A row no allocator office owns
 * (`officeOrganizationId` NULL, every row that predates offices) stays exactly
 * as readable as it always was. A row an office owns is an entity of that
 * office, and is read only within the reader's entity scope there
 * ({@link OfficeScope}): every entity of an office where their membership has
 * `entityScopeAll`, otherwise the entities their membership lists or their
 * active auditor grants name. The manager whose register the row is in
 * (`organizationId`, a MANAGER organization the reader belongs to) reads it
 * too: an office's entity investing in a fund is that fund's investor. A
 * caller with no identity, or none of these, reads none. The investor's
 * records (`Holding`, `InvestorTransaction`, `InvestorDocument`,
 * `TaxDocument`) are read under the same rule, through their investor, so an
 * entity hidden at the root is not served through its records. Like `Strategy`, the predicate leaves every other row
 * as readable as before, so it holds in every mode. Its update, delete and
 * upsert fields are classified too, held to the rows no office owns
 * ({@link buildWriteScopeWhere}): an office's entities are the service's to
 * write, which is what the mutation guard's `service_only` rule says once it
 * enforces.
 */
export const READ_SCOPED_MODELS = [
  'Strategy',
  'RoleAssignment',
  'AuditorGrant',
  'EntityGroup',
  'Investor',
  'Holding',
  'InvestorTransaction',
  'InvestorDocument',
  'TaxDocument',
  ...REGISTER_MODELS,
  ...ORGANISATION_DECISION_MODELS,
  ...FUND_RECORD_MODELS,
  ...OFFICE_GOVERNANCE_MODELS,
  ...OFFICE_ENTITY_RECORD_MODELS,
] as const;

/**
 * The access models: who holds a per-workspace role (`RoleAssignment`), which
 * auditor may read which entities (`AuditorGrant`), and an office's entity
 * groups (`EntityGroup`). Each belongs to one organization, and a member reads
 * only their own organization's rows. They were born after the tenancy guard,
 * so they are scoped in every mode and refuse an unauthenticated read.
 */
export const ACCESS_MODELS = ['RoleAssignment', 'AuditorGrant', 'EntityGroup'] as const;

/**
 * A read-scoped model whose user writes are also held to a scope, in every
 * mode ({@link buildWriteScopeWhere}). Only {@link READ_SCOPED_MODELS} members.
 */
const WRITE_HELD_READ_SCOPED_MODELS = ['Investor'] as const;

/**
 * The models whose user scope depends on the caller's entity scope in each
 * allocator office ({@link OfficeScope}), not only on their organizations.
 */
export const OFFICE_SCOPED_MODELS: ReadonlySet<string> = new Set<string>([
  'Investor',
  'Holding',
  'InvestorTransaction',
  'InvestorDocument',
  'TaxDocument',
  'HolderAccount',
  ...OFFICE_ENTITY_RECORD_MODELS,
  'AuditorGrant',
  'EntityGroup',
]);

/** A model scoped on read only (see {@link READ_SCOPED_MODELS}). */
export type ReadScopedModel = (typeof READ_SCOPED_MODELS)[number];

/**
 * The tenancy, notification and desk models subject to row-level scoping.
 * Everything else (AlpacaAccount, Trade, User, …) is intentionally out of
 * scope for this change — see the SP2-G7 gap and the follow-ups in the
 * middleware docs.
 */
export const GOVERNED_MODELS = [
  'Organization',
  'OrgMembership',
  'Fund',
  'FundAssignment',
  'BrokerageAccount',
  'NotificationEvent',
  'NotificationDelivery',
  'NotificationPreference',
  ...DESK_MODELS,
] as const;

/**
 * Governed models whose scoping is enforced in every mode, `off` included,
 * and which refuse an unauthenticated caller outright.
 *
 * `TENANCY_SCOPING_MODE` stages the rollout for models that had live traffic
 * before scoping existed: shadow proves no legitimate caller is caught before
 * enforcement can break one, and `off` rolls back to the unscoped behaviour.
 * The desk models were born after the guard and have never been served
 * unscoped, so there is no caller for shadow to protect and no unscoped
 * behaviour for `off` to restore. Holding them in shadow would only serve a
 * user's conversations, push endpoints and second-factor state to whoever
 * asks while the shadow series accumulated.
 */
export const ALWAYS_ENFORCED_MODELS: ReadonlySet<string> = new Set<string>([
  ...DESK_MODELS,
  ...READ_SCOPED_MODELS,
]);

/** Whether a governed model is scoped in every mode (see {@link ALWAYS_ENFORCED_MODELS}). */
export function isAlwaysEnforced(model: string): boolean {
  return ALWAYS_ENFORCED_MODELS.has(model);
}

/** A model name subject to row-level tenancy scoping on reads and writes. */
export type GovernedModel = (typeof GOVERNED_MODELS)[number];

/** Any model the tenancy middleware scopes: governed, or read-scoped only. */
export type ScopedModel = GovernedModel | ReadScopedModel;

/**
 * Operation family for a governed resolver field:
 *
 *   - `whereScope`  — carries a `where` argument; enforce AND-injects the scope
 *     fragment (reads narrow to entitled rows; update/delete of a cross-tenant
 *     row raise Prisma `P2025`). Covers the find, aggregate, groupBy, update,
 *     and delete operation families.
 *   - `createScope` — carries a `data` argument; enforce denies when the target
 *     tenant is not entitled. Covers createOne/createMany/createManyAndReturn.
 *   - `upsertScope` — carries both `where` and create `data`; enforce injects
 *     the where scope AND verifies the create payload.
 */
export type GovernedOpKind = 'whereScope' | 'createScope' | 'upsertScope';

/** Resolution of a resolver field name onto its governed model + op kind. */
export interface GovernedField {
  readonly model: ScopedModel;
  readonly opKind: GovernedOpKind;
}

/**
 * The plural (findMany) GraphQL field name typegraphql-prisma generates per
 * model. Hardcoded (rather than reconstructed via a pluralization library) for
 * the 8 governed models so classification is exact and drift-proof; the
 * singular (findUnique) field name is the lower-camel model name.
 */
const PLURAL_FIELD: Record<ScopedModel, string> = {
  Organization: 'organizations',
  OrgMembership: 'orgMemberships',
  Fund: 'funds',
  FundAssignment: 'fundAssignments',
  BrokerageAccount: 'brokerageAccounts',
  NotificationEvent: 'notificationEvents',
  NotificationDelivery: 'notificationDeliveries',
  NotificationPreference: 'notificationPreferences',
  Follow: 'follows',
  AutoFollowRule: 'autoFollowRules',
  PushSubscription: 'pushSubscriptions',
  AdaConversation: 'adaConversations',
  AdaMessage: 'adaMessages',
  UserTotp: 'userTotps',
  DeskDecision: 'deskDecisions',
  FeatureFlagOverride: 'featureFlagOverrides',
  Strategy: 'strategies',
  RoleAssignment: 'roleAssignments',
  AuditorGrant: 'auditorGrants',
  EntityGroup: 'entityGroups',
  Investor: 'investors',
  Holding: 'holdings',
  InvestorTransaction: 'investorTransactions',
  InvestorDocument: 'investorDocuments',
  TaxDocument: 'taxDocuments',
  Approval: 'approvals',
  ApprovalDecision: 'approvalDecisions',
  FundDealingState: 'fundDealingStates',
  HolderFreeze: 'holderFreezes',
  ShareClass: 'shareClasses',
  HolderAccount: 'holderAccounts',
  FundTermsVersion: 'fundTermsVersions',
  PolicyVersion: 'policyVersions',
  PolicyAllocationRange: 'policyAllocationRanges',
  ApprovalMatrixRule: 'approvalMatrixRules',
  Absence: 'absences',
  Proposal: 'proposals',
  CashBalance: 'cashBalances',
  OfficePause: 'officePauses',
};

/** The read fields typegraphql-prisma generates for a model. */
function readFieldsOf(model: ScopedModel): string[] {
  return [
    PLURAL_FIELD[model], // findMany
    lowerFirst(model), // findUnique
    `get${model}`, // findUniqueOrThrow
    `findFirst${model}`,
    `findFirst${model}OrThrow`,
    `aggregate${model}`,
    `groupBy${model}`,
  ];
}

/** Lower-camel the first character of a model name (e.g. `Fund` → `fund`). */
function lowerFirst(value: string): string {
  return value.length === 0 ? value : value[0].toLowerCase() + value.slice(1);
}

/**
 * Static map of every generated resolver field name → its governed model +
 * operation kind. Built once at module load from the model list and the
 * deterministic typegraphql-prisma naming templates.
 */
const GOVERNED_FIELD_MAP: ReadonlyMap<string, GovernedField> = (() => {
  const map = new Map<string, GovernedField>();
  for (const model of READ_SCOPED_MODELS) {
    for (const field of readFieldsOf(model)) {
      map.set(field, { model, opKind: 'whereScope' });
    }
  }
  for (const model of WRITE_HELD_READ_SCOPED_MODELS) {
    for (const field of [
      `updateOne${model}`,
      `updateMany${model}`,
      `deleteOne${model}`,
      `deleteMany${model}`,
      // An upsert's `where` decides which row its update branch writes; held
      // to the write scope, an office's entity is never found, and the create
      // branch is the mutation guard's to decide.
      `upsertOne${model}`,
    ]) {
      map.set(field, { model, opKind: 'whereScope' });
    }
  }
  for (const model of GOVERNED_MODELS) {
    const whereScopeFields = [
      ...readFieldsOf(model),
      `updateOne${model}`,
      `updateMany${model}`,
      `deleteOne${model}`,
      `deleteMany${model}`,
    ];
    for (const field of whereScopeFields) {
      map.set(field, { model, opKind: 'whereScope' });
    }
    for (const field of [
      `createOne${model}`,
      `createMany${model}`,
      `createManyAndReturn${model}`,
    ]) {
      map.set(field, { model, opKind: 'createScope' });
    }
    map.set(`upsertOne${model}`, { model, opKind: 'upsertScope' });
  }
  return map;
})();

/**
 * Classify a root Query/Mutation field name as a governed tenancy operation.
 *
 * @param fieldName - The GraphQL field name (`info.fieldName`).
 * @returns The {@link GovernedField}, or `null` when the field is not governed.
 */
export function classifyGovernedField(fieldName: string): GovernedField | null {
  return GOVERNED_FIELD_MAP.get(fieldName) ?? null;
}

// -----------------------------------------------------------------------------
// Entitlement resolution
// -----------------------------------------------------------------------------

/**
 * The set of tenants a user-scoped caller is entitled to. `orgIds` come from
 * their OrgMembership rows; `fundIds` are the union of funds owned by those
 * orgs and funds they are directly assigned to via FundAssignment.
 */
export interface Entitlement {
  readonly userId: string;
  readonly orgIds: readonly string[];
  readonly fundIds: readonly string[];
}

/**
 * Minimal structural subset of the Prisma client used to resolve entitlement.
 * Declared narrowly so the resolver can be unit-tested with a fake and so this
 * pure module never depends on the generated `PrismaClient` type.
 */
export interface EntitlementPrismaClient {
  orgMembership: {
    findMany(args: {
      where: { userId: string };
      select: { organizationId: true };
    }): Promise<Array<{ organizationId: string }>>;
  };
  fund: {
    findMany(args: {
      where: { organizationId: { in: string[] } };
      select: { id: true };
    }): Promise<Array<{ id: string }>>;
  };
  fundAssignment: {
    findMany(args: {
      where: { userId: string };
      select: { fundId: true };
    }): Promise<Array<{ fundId: string }>>;
  };
}

/** De-duplicate a string array, preserving first-seen order. */
function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values));
}

/**
 * Resolve the {@link Entitlement} for a user id by reading their org
 * memberships, the funds owned by those orgs, and any directly-assigned funds.
 *
 * A user with no memberships resolves to empty id sets, which makes every
 * governed read return nothing under enforcement — the correct fail-closed
 * posture for a caller entitled to no tenants.
 *
 * @param prisma - Prisma client (or a structural subset).
 * @param userId - The caller's user id (JWT `sub`).
 * @returns The resolved entitlement.
 */
export async function resolveEntitlement(
  prisma: EntitlementPrismaClient,
  userId: string
): Promise<Entitlement> {
  const memberships = await prisma.orgMembership.findMany({
    where: { userId },
    select: { organizationId: true },
  });
  const orgIds = unique(memberships.map((m) => m.organizationId));

  const [orgFunds, assignments] = await Promise.all([
    orgIds.length > 0
      ? prisma.fund.findMany({
          where: { organizationId: { in: orgIds } },
          select: { id: true },
        })
      : Promise.resolve([] as Array<{ id: string }>),
    prisma.fundAssignment.findMany({
      where: { userId },
      select: { fundId: true },
    }),
  ]);

  const fundIds = unique([
    ...orgFunds.map((f) => f.id),
    ...assignments.map((a) => a.fundId),
  ]);

  return { userId, orgIds, fundIds };
}

// -----------------------------------------------------------------------------
// Office (entity) scope resolution
// -----------------------------------------------------------------------------

/** The entities of one allocator office a caller may read, when not every one. */
export interface OfficeEntityList {
  readonly officeId: string;
  readonly investorIds: readonly string[];
}

/**
 * A user's entity scope across allocator offices: the offices where their
 * membership has `entityScopeAll`, and for every other office they belong to
 * or hold an active auditor grant in, exactly the entities listed. Fails
 * closed: an office missing from both lists is an office whose entities the
 * caller does not see.
 */
export interface OfficeScope {
  readonly allOfficeIds: readonly string[];
  readonly listed: readonly OfficeEntityList[];
  /**
   * The MANAGER organizations the caller belongs to: an office-owned entity
   * on one of their registers (`Investor.organizationId`) is their investor.
   */
  readonly managerOrgIds: readonly string[];
}

/** The scope that sees no office's entities. */
export const NO_OFFICE_SCOPE: OfficeScope = { allOfficeIds: [], listed: [], managerOrgIds: [] };

/** The Prisma delegates {@link resolveOfficeScope} reads; narrow so a test can pass a fake. */
export interface OfficeScopePrismaClient {
  orgMembership: {
    findMany(args: {
      where: { userId: string };
      select: {
        organizationId: true;
        entityScopeAll: true;
        entityScopeIds: true;
        organization: { select: { kind: true } };
      };
    }): Promise<Array<{ organizationId: string; organization: { kind: string } | null } & EntityScopeColumns>>;
  };
  auditorGrant: {
    findMany(args: {
      where: Record<string, unknown>;
      select: { officeOrganizationId: true; entityIds: true; expiresAt: true; revokedAt: true };
    }): Promise<
      Array<{ officeOrganizationId: string; entityIds: string[] | null; expiresAt: Date; revokedAt: Date | null }>
    >;
  };
}

/**
 * Resolve a user's {@link OfficeScope} from their memberships and the auditor
 * grants active at `now` ({@link isAuditorGrantActive}, checked per row as
 * well as in the query). Each office's scope is the membership's
 * ({@link resolveEntityScope}) widened by that office's grants
 * ({@link withGrantedEntities}), the same rule `officeEntities` serves.
 *
 * @param prisma - Prisma client (or a structural subset).
 * @param userId - The caller's user id (JWT `sub`).
 * @param now - The instant grants are judged at.
 * @returns The resolved scope.
 */
export async function resolveOfficeScope(
  prisma: OfficeScopePrismaClient,
  userId: string,
  now: Date
): Promise<OfficeScope> {
  const [memberships, grants] = await Promise.all([
    prisma.orgMembership.findMany({
      where: { userId },
      select: {
        organizationId: true,
        entityScopeAll: true,
        entityScopeIds: true,
        organization: { select: { kind: true } },
      },
    }),
    prisma.auditorGrant.findMany({
      where: { AND: [activeAuditorGrantWhere(now), { userId: { equals: userId } }] },
      select: { officeOrganizationId: true, entityIds: true, expiresAt: true, revokedAt: true },
    }),
  ]);
  const scopes = new Map<string, EntityScope>();
  const managerOrgIds: string[] = [];
  for (const membership of memberships) {
    scopes.set(membership.organizationId, resolveEntityScope(membership));
    // Only a kind read as MANAGER makes a register the caller's; an absent
    // organization or any other kind does not.
    if (membership.organization?.kind === 'MANAGER') managerOrgIds.push(membership.organizationId);
  }
  for (const grant of grants) {
    if (!isAuditorGrantActive(grant, now)) continue;
    const base = scopes.get(grant.officeOrganizationId) ?? resolveEntityScope(null);
    scopes.set(grant.officeOrganizationId, withGrantedEntities(base, grant.entityIds ?? []));
  }
  const allOfficeIds: string[] = [];
  const listed: OfficeEntityList[] = [];
  for (const [officeId, scope] of scopes) {
    if (scope.all) allOfficeIds.push(officeId);
    else if (scope.investorIds.length > 0) listed.push({ officeId, investorIds: scope.investorIds });
  }
  return { allOfficeIds, listed, managerOrgIds: unique(managerOrgIds) };
}

/**
 * The `Investor` rows a user may READ: every row no office owns, every entity
 * of an office where they see all, and the listed entities of the others.
 * Filter-object forms throughout (see {@link eq}).
 */
function investorReadScope(office: OfficeScope): WhereFragment {
  return {
    OR: [
      { officeOrganizationId: { equals: null } },
      { organizationId: { in: [...office.managerOrgIds] } },
      { officeOrganizationId: { in: [...office.allOfficeIds] } },
      ...office.listed.map((entry) => ({
        officeOrganizationId: { equals: entry.officeId },
        id: { in: [...entry.investorIds] },
      })),
    ],
  };
}

/** The `Investor` rows no office owns: what a caller with no office scope reads, and what a user writes. */
const INVESTOR_NOT_OFFICE_OWNED: WhereFragment = { officeOrganizationId: { equals: null } };

/**
 * Whether a row an office owns may be served to a reader with this scope: the
 * per-row form of {@link investorReadScope}, for rows reached through a
 * relation rather than a root read.
 *
 * @param row - The row's office and id, as Prisma returned it.
 * @param office - The reader's scope, or `null` for a reader with none.
 */
export function investorRowVisible(
  row: { readonly id?: unknown; readonly officeOrganizationId?: unknown; readonly organizationId?: unknown },
  office: OfficeScope | null
): boolean {
  if (row.officeOrganizationId === null) return true;
  if (typeof row.officeOrganizationId !== 'string' || typeof row.id !== 'string' || office === null) return false;
  const officeId = row.officeOrganizationId;
  const id = row.id;
  if (typeof row.organizationId === 'string' && office.managerOrgIds.includes(row.organizationId)) return true;
  if (office.allOfficeIds.includes(officeId)) return true;
  return office.listed.some((entry) => entry.officeId === officeId && entry.investorIds.includes(id));
}

// -----------------------------------------------------------------------------
// Scope predicate construction + injection
// -----------------------------------------------------------------------------

/** A Prisma `where`-fragment object. */
export type WhereFragment = Record<string, unknown>;

/**
 * The Strategy rows a user may READ: every SYSTEM strategy (no authoring
 * kind), and an authored strategy only in a fund they belong to. An authored
 * row with no fund belongs to no fund, so no user reads it.
 */
/**
 * The read scope of an office's own records about its entities
 * ({@link OFFICE_ENTITY_RECORD_MODELS}), by their `officeId` and
 * `investorId` columns: every row of an office where the reader sees all
 * entities, otherwise the rows of the entities they see there. No other row,
 * and none at all without an office scope.
 *
 * @param office - The reader's office scope.
 */
function officeEntityRecordScope(office: OfficeScope): WhereFragment {
  return {
    OR: [
      { officeId: { in: [...office.allOfficeIds] } },
      ...office.listed.map((entry) => ({
        officeId: { equals: entry.officeId },
        investorId: { in: [...entry.investorIds] },
      })),
    ],
  };
}

/** Matches no row. */
const NOTHING_SCOPE: WhereFragment = { id: { in: [] } };

/**
 * The read scope of a holder account: within the reader's entity scope in
 * the entity's office, or on a register of a manager the reader belongs to
 * (the account's fund's organisation, or the entity's register). Unlike the
 * older entity records, an account of an entity no office owns is not open
 * to every reader: the model was born after the guard, so it has no reader
 * to keep.
 *
 * @param office - The reader's office scope.
 */
function holderAccountReadScope(office: OfficeScope): WhereFragment {
  return {
    OR: [
      { fund: { is: { organizationId: { in: [...office.managerOrgIds] } } } },
      {
        investor: {
          is: {
            OR: [
              { organizationId: { in: [...office.managerOrgIds] } },
              { officeOrganizationId: { in: [...office.allOfficeIds] } },
              ...office.listed.map((entry) => ({
                officeOrganizationId: { equals: entry.officeId },
                id: { in: [...entry.investorIds] },
              })),
            ],
          },
        },
      },
    ],
  };
}

function strategyReadScope(fundIds: string[]): WhereFragment {
  return { OR: [{ kind: { equals: null } }, { fundId: { in: fundIds } }] };
}

/** The AdaConversation rows a user may READ: their own, and shared ones in an entitled fund. */
function adaConversationReadScope(ent: Entitlement, fundIds: string[]): WhereFragment {
  return {
    OR: [{ userId: { equals: ent.userId } }, { sharedWithOrg: { equals: true }, fundId: { in: fundIds } }],
  };
}

/**
 * Equality on a scalar column, in the filter-object form.
 *
 * The fragment is injected into the GraphQL `where` argument BEFORE
 * TypeGraphQL converts the arguments into the generated input classes, and
 * the column's input type there is a filter class (`UuidFilter`,
 * `StringFilter`). A bare value (`{ userId: 'u' }`) is valid Prisma but is not
 * a filter object, so the conversion turns it into an empty filter, which
 * matches every row: the scope would silently stop scoping. `{ equals }` is
 * the form both the conversion and Prisma read the same way.
 */
function eq(value: string): { equals: string } {
  return { equals: value };
}

/**
 * Build the Prisma `where` fragment that restricts reads/writes of a governed
 * model to the caller's entitled rows:
 *
 *   - Organization → `id ∈ orgIds`
 *   - OrgMembership → `organizationId ∈ orgIds`
 *   - Fund → `organizationId ∈ orgIds` OR `id ∈ fundIds` (covers assigned funds
 *     in an org the user is not a member of)
 *   - FundAssignment / BrokerageAccount → `fundId ∈ fundIds`
 *   - NotificationEvent → `orgId ∈ orgIds` OR `fundId ∈ fundIds` OR
 *     `actorUserId == userId`
 *   - NotificationDelivery → `recipientUserId == userId`
 *   - NotificationPreference → `userId == userId`
 *   - RoleAssignment → `organizationId ∈ orgIds`
 *   - AuditorGrant → the caller's own grants, and every grant of an office
 *     where they see all entities (a grant names entities, so a member with
 *     a listed scope does not read other people's)
 *   - EntityGroup → `officeId` an office where they see all entities (a group
 *     names entities, for the same reason)
 *   - Investor → no office owns it, or it is in the caller's entity scope
 *   - Approval → its organisation and workspace are granted to the caller
 *     ({@link ApprovalReadScope}); ApprovalDecision → through its approval
 *   - FundDealingState / HolderFreeze → the fund's organisation ∈ orgIds
 *
 * The three office-scoped models ({@link OFFICE_SCOPED_MODELS}) read the
 * caller's {@link OfficeScope}; without one they fail closed.
 *
 * @param model - The governed model.
 * @param ent - The caller's entitlement.
 * @param office - The caller's office scope, for the office-scoped models.
 * @param approvals - The caller's approval scope, for `Approval` and its decisions.
 * @param governanceOfficeIds - The offices whose policy and authority the caller reads, for {@link OFFICE_GOVERNANCE_MODELS}.
 * @returns A Prisma `where` fragment.
 */
export function buildScopeWhere(
  model: ScopedModel,
  ent: Entitlement,
  office: OfficeScope = NO_OFFICE_SCOPE,
  approvals: ApprovalReadScope = NO_APPROVAL_SCOPE,
  governanceOfficeIds: readonly string[] = []
): WhereFragment {
  const orgIds = [...ent.orgIds];
  const fundIds = [...ent.fundIds];
  switch (model) {
    case 'Organization':
      return { id: { in: orgIds } };
    case 'OrgMembership':
      return { organizationId: { in: orgIds } };
    case 'Fund':
      return {
        OR: [{ organizationId: { in: orgIds } }, { id: { in: fundIds } }],
      };
    case 'FundAssignment':
      return { fundId: { in: fundIds } };
    case 'BrokerageAccount':
      return { fundId: { in: fundIds } };
    case 'NotificationEvent':
      return {
        OR: [
          { orgId: { in: orgIds } },
          { fundId: { in: fundIds } },
          { actorUserId: eq(ent.userId) },
        ],
      };
    case 'NotificationDelivery':
      return { recipientUserId: eq(ent.userId) };
    case 'NotificationPreference':
    case 'Follow':
    case 'PushSubscription':
    case 'UserTotp':
      return { userId: eq(ent.userId) };
    case 'AutoFollowRule':
    case 'DeskDecision':
      return { fundId: { in: fundIds } };
    case 'AdaConversation':
      return adaConversationReadScope(ent, fundIds);
    case 'AdaMessage':
      return { conversation: { is: adaConversationReadScope(ent, fundIds) } };
    case 'FeatureFlagOverride':
      return { OR: [{ userId: eq(ent.userId) }, { organizationId: { in: orgIds } }] };
    case 'Strategy':
      return strategyReadScope(fundIds);
    case 'RoleAssignment':
      return { organizationId: { in: orgIds } };
    case 'AuditorGrant':
      return {
        OR: [{ userId: eq(ent.userId) }, { officeOrganizationId: { in: [...office.allOfficeIds] } }],
      };
    case 'EntityGroup':
      return { officeId: { in: [...office.allOfficeIds] } };
    case 'Investor':
      return investorReadScope(office);
    case 'Holding':
    case 'InvestorTransaction':
    case 'TaxDocument':
      return { investor: { is: investorReadScope(office) } };
    case 'HolderAccount':
      return holderAccountReadScope(office);
    case 'InvestorDocument':
      // A fund-wide document names no investor and keeps its reach.
      return { OR: [{ investorId: { equals: null } }, { investor: { is: investorReadScope(office) } }] };
    case 'Approval':
      return approvalReadWhere(approvals);
    case 'ApprovalDecision':
      return { approval: { is: approvalReadWhere(approvals) } };
    case 'PolicyVersion':
    case 'ApprovalMatrixRule':
    case 'Absence':
    case 'OfficePause':
      return { officeId: { in: [...governanceOfficeIds] } };
    case 'Proposal':
    case 'CashBalance':
      return officeEntityRecordScope(office);
    case 'PolicyAllocationRange':
      return { policyVersion: { is: { officeId: { in: [...governanceOfficeIds] } } } };
    case 'FundDealingState':
    case 'HolderFreeze':
    case 'ShareClass':
    case 'FundTermsVersion':
      // The fund's organisation's members (and, for the fund records, its
      // in-force role holders, whose organisations the read entitlement
      // carries); an assignment to the fund alone is not membership.
      return { fund: { is: { organizationId: { in: orgIds } } } };
  }
}

/** The models whose rows are an office entity or one of its records (read through the investor scope). */
export const INVESTOR_RECORD_MODELS: ReadonlySet<string> = new Set([
  'Investor',
  'Holding',
  'InvestorTransaction',
  'InvestorDocument',
  'TaxDocument',
  'HolderAccount',
]);

/**
 * The read scope of an office entity or one of its records, for a user
 * (their office scope) or an unauthenticated caller (`null`): the rows no
 * office owns, plus an office's within the reader's entity scope. The same
 * fragment {@link buildScopeWhere} and {@link anonymousScopeWhere} inject at
 * the root, for the relation reads and relation counts that reach these rows
 * from another root.
 *
 * @param model - One of {@link INVESTOR_RECORD_MODELS}.
 * @param office - The reader's office scope, or `null` for no identity.
 * @returns The Prisma `where` fragment, or `null` for a model not listed.
 */
export function investorRecordReadScope(model: string, office: OfficeScope | null): WhereFragment | null {
  const investor = office === null ? INVESTOR_NOT_OFFICE_OWNED : investorReadScope(office);
  switch (model) {
    case 'Investor':
      return investor;
    case 'Holding':
    case 'InvestorTransaction':
    case 'TaxDocument':
      return { investor: { is: investor } };
    case 'HolderAccount':
      return office === null ? NOTHING_SCOPE : holderAccountReadScope(office);
    case 'InvestorDocument':
      return { OR: [{ investorId: { equals: null } }, { investor: { is: investor } }] };
    default:
      return null;
  }
}

/**
 * The models a user may READ in an organisation where their only tie is an
 * in-force workspace role (`RoleAssignment`): the organisation's row, its
 * funds and their share classes and dealing terms, read-only (GAP-MO-ROLE-03). Writes and every other model stay
 * membership-scoped.
 */
export const ROLE_READABLE_MODELS: ReadonlySet<string> = new Set(['Organization', 'Fund', ...FUND_RECORD_MODELS]);

/** The narrow Prisma surface {@link resolveRoleHeldOrgIds} reads. */
export interface RoleOrgPrismaClient {
  roleAssignment: {
    findMany(args: {
      where: Record<string, unknown>;
      select: { organizationId: true };
    }): Promise<Array<{ organizationId: string }>>;
  };
}

/**
 * The organisations a user holds a workspace role in, in force at `now`.
 *
 * @param prisma - The Prisma client (or a structural subset).
 * @param userId - The reader.
 * @param now - The instant the assignments are judged at.
 * @returns The organisation ids, de-duplicated.
 */
export async function resolveRoleHeldOrgIds(
  prisma: RoleOrgPrismaClient,
  userId: string,
  now: Date
): Promise<string[]> {
  const rows = await prisma.roleAssignment.findMany({
    where: { userId, ...activeRoleAssignmentWhere(now) },
    select: { organizationId: true },
  });
  return unique(rows.map((row) => row.organizationId));
}

/**
 * The entitlement an `Organization` or `Fund` READ is scoped by: the
 * memberships' organisations plus the role-held ones. `fundIds` is unchanged,
 * so no fund-scoped model widens, and it is never used for a write.
 *
 * @param ent - The membership entitlement.
 * @param roleOrgIds - From {@link resolveRoleHeldOrgIds}.
 * @returns The widened read entitlement.
 */
export function withRoleHeldOrganizations(ent: Entitlement, roleOrgIds: readonly string[]): Entitlement {
  return { ...ent, orgIds: unique([...ent.orgIds, ...roleOrgIds]) };
}

/**
 * The scope a WRITE (update, upsert, delete) must stay inside. Identical to
 * {@link buildScopeWhere} except for Ada conversations: a conversation shared
 * with the organization is readable by its members but writable only by its
 * author, and the same holds for its messages. A Strategy is written by a
 * user only as their own authored draft, in a fund they belong to; a SYSTEM
 * strategy is never in a user's write scope.
 *
 * An `Investor` an office owns is never in a user's write scope (see
 * {@link READ_SCOPED_MODELS}).
 *
 * @param model - The governed model.
 * @param ent - The caller's entitlement.
 * @param office - The caller's office scope, for the office-scoped models.
 * @returns A Prisma `where` fragment.
 */
export function buildWriteScopeWhere(
  model: ScopedModel,
  ent: Entitlement,
  office: OfficeScope = NO_OFFICE_SCOPE
): WhereFragment {
  if (model === 'Investor') return INVESTOR_NOT_OFFICE_OWNED;
  if (model === 'Strategy') {
    return {
      kind: { not: null },
      ownerUserId: eq(ent.userId),
      fundId: { in: [...ent.fundIds] },
    };
  }
  if (model === 'AdaConversation') return { userId: eq(ent.userId) };
  if (model === 'AdaMessage') return { conversation: { is: { userId: eq(ent.userId) } } };
  return buildScopeWhere(model, ent, office);
}

/**
 * The scope an UNAUTHENTICATED read of a model is held to, or `null` when the
 * model has none (it is then passed or refused by the middleware's mode
 * rules). A caller with no identity belongs to no fund, so it reads only the
 * SYSTEM strategies and never an authored one, and to no office, so it reads
 * only the investors no office owns.
 *
 * @param model - The scoped model.
 * @returns A Prisma `where` fragment, or `null`.
 */
export function anonymousScopeWhere(model: ScopedModel): WhereFragment | null {
  switch (model) {
    case 'Strategy':
      return { kind: { equals: null } };
    case 'Investor':
      return INVESTOR_NOT_OFFICE_OWNED;
    case 'Holding':
    case 'InvestorTransaction':
    case 'TaxDocument':
      return { investor: { is: INVESTOR_NOT_OFFICE_OWNED } };
    case 'HolderAccount':
      return NOTHING_SCOPE;
    case 'InvestorDocument':
      return { OR: [{ investorId: { equals: null } }, { investor: { is: INVESTOR_NOT_OFFICE_OWNED } }] };
    default:
      return null;
  }
}

/**
 * AND-compose a scope fragment onto a caller-supplied `where`, preserving any
 * top-level fields (including a unique selector such as `id`/`slug`) so
 * `findUnique`/`update`/`delete` remain valid under Prisma extendedWhereUnique.
 * The scope is appended to the `AND` array rather than overwriting caller keys.
 *
 * @param where - The caller-supplied `where` (may be `undefined`).
 * @param scope - The scope fragment from {@link buildScopeWhere}.
 * @returns A new `where` object with the scope ANDed in.
 */
export function injectScopeWhere(
  where: WhereFragment | undefined,
  scope: WhereFragment
): WhereFragment {
  const base: WhereFragment = where ? { ...where } : {};
  const existing = base.AND;
  const existingAnd: unknown[] = Array.isArray(existing)
    ? (existing as unknown[])
    : existing !== undefined
      ? [existing]
      : [];
  base.AND = [...existingAnd, scope];
  return base;
}

// -----------------------------------------------------------------------------
// Create-payload scope checks
// -----------------------------------------------------------------------------

/**
 * Read a foreign-key id from a create payload, supporting both the scalar form
 * (`{ organizationId: 'x' }`) and the typegraphql-prisma nested relation form
 * (`{ organization: { connect: { id: 'x' } } }`).
 */
function readConnectId(
  data: Record<string, unknown>,
  scalarField: string,
  relationField: string
): string | undefined {
  const scalar = data[scalarField];
  if (typeof scalar === 'string') return scalar;
  const relation = data[relationField];
  if (relation && typeof relation === 'object') {
    const connect = (relation as Record<string, unknown>).connect;
    if (connect && typeof connect === 'object') {
      const id = (connect as Record<string, unknown>).id;
      if (typeof id === 'string') return id;
    }
  }
  return undefined;
}

/** Whether a single create payload lands in a tenant the caller is entitled to. */
function singleDataInScope(
  model: ScopedModel,
  data: Record<string, unknown>,
  ent: Entitlement
): boolean {
  const orgIds = new Set(ent.orgIds);
  const fundIds = new Set(ent.fundIds);
  switch (model) {
    case 'Organization':
      // Self-service org creation (onboarding): the caller becomes the owner.
      // This creates a brand-new tenant, not a cross-tenant access, so it is
      // permitted. Membership creation into an EXISTING org is scoped below.
      return true;
    case 'OrgMembership': {
      const orgId = readConnectId(data, 'organizationId', 'organization');
      return orgId !== undefined && orgIds.has(orgId);
    }
    case 'Fund': {
      const orgId = readConnectId(data, 'organizationId', 'organization');
      return orgId !== undefined && orgIds.has(orgId);
    }
    case 'FundAssignment': {
      const fundId = readConnectId(data, 'fundId', 'fund');
      return fundId !== undefined && fundIds.has(fundId);
    }
    case 'BrokerageAccount': {
      const fundId = readConnectId(data, 'fundId', 'fund');
      return fundId !== undefined && fundIds.has(fundId);
    }
    case 'NotificationEvent': {
      const orgId = readConnectId(data, 'orgId', 'organization');
      const fundId = readConnectId(data, 'fundId', 'fund');
      return (
        (orgId !== undefined && orgIds.has(orgId)) ||
        (fundId !== undefined && fundIds.has(fundId)) ||
        data.actorUserId === ent.userId
      );
    }
    case 'NotificationDelivery': {
      const recipientId = readConnectId(
        data,
        'recipientUserId',
        'recipient'
      );
      return recipientId === ent.userId;
    }
    case 'NotificationPreference':
    case 'PushSubscription':
    case 'UserTotp': {
      const userId = readConnectId(data, 'userId', 'user');
      return userId === ent.userId;
    }
    case 'Follow':
    case 'AdaConversation': {
      const userId = readConnectId(data, 'userId', 'user');
      const fundId = readConnectId(data, 'fundId', 'fund');
      return userId === ent.userId && fundId !== undefined && fundIds.has(fundId);
    }
    case 'AutoFollowRule': {
      const ownerId = readConnectId(data, 'ownerId', 'owner');
      const fundId = readConnectId(data, 'fundId', 'fund');
      return ownerId === ent.userId && fundId !== undefined && fundIds.has(fundId);
    }
    case 'DeskDecision': {
      const fundId = readConnectId(data, 'fundId', 'fund');
      return fundId !== undefined && fundIds.has(fundId);
    }
    case 'FeatureFlagOverride': {
      const userId = readConnectId(data, 'userId', 'user');
      const orgId = readConnectId(data, 'organizationId', 'organization');
      if (userId !== undefined && orgId !== undefined) return false;
      return userId === ent.userId || (orgId !== undefined && orgIds.has(orgId));
    }
    case 'AdaMessage':
      // A message's tenant is its conversation's, which the payload names only
      // by id: it cannot be proven from the payload alone. The callers that can
      // read the database resolve it with {@link parentScopedCreateInScope}.
      return false;
    case 'Strategy':
      // No create is classified for Strategy: a user creates one only through
      // createStrategyDraft, which checks the fund itself.
      return false;
    case 'RoleAssignment':
    case 'AuditorGrant':
    case 'EntityGroup':
    case 'Investor':
    case 'Holding':
    case 'InvestorTransaction':
    case 'InvestorDocument':
    case 'TaxDocument':
    case 'HolderAccount':
    case 'Approval':
    case 'ApprovalDecision':
    case 'FundDealingState':
    case 'HolderFreeze':
    case 'ShareClass':
    case 'FundTermsVersion':
    case 'PolicyVersion':
    case 'PolicyAllocationRange':
    case 'ApprovalMatrixRule':
    case 'Absence':
    case 'Proposal':
    case 'CashBalance':
    case 'OfficePause':
      // Read-scoped only: no create is classified, and the mutation guard
      // holds every generated write of an access model, an entity, an
      // approval or a dealing record to the service.
      return false;
  }
}

/** A governed model whose create payload is scoped by a parent row it references. */
interface CreateParent {
  readonly model: GovernedModel;
  readonly scalarField: string;
  readonly relationField: string;
}

const CREATE_PARENTS: Partial<Record<ScopedModel, CreateParent>> = {
  AdaMessage: { model: 'AdaConversation', scalarField: 'conversationId', relationField: 'conversation' },
};

/** Minimal delegate for reading a parent row under a scope fragment. */
export interface ParentScopeReader {
  findFirst(args: { where: WhereFragment; select: { id: true } }): Promise<{ id: string } | null>;
}

/** The parent delegates {@link parentScopedCreateInScope} reads. */
export interface ParentScopePrismaClient {
  adaConversation: ParentScopeReader;
}

/** Whether a model's create is scoped by a parent row (see {@link parentScopedCreateInScope}). */
export function hasCreateParent(model: ScopedModel): boolean {
  return CREATE_PARENTS[model] !== undefined;
}

/**
 * Whether a create payload (or every element of a createMany payload) names a
 * parent row the caller may WRITE. Used for models whose tenant is their
 * parent's, which {@link dataInScope} cannot decide from the payload alone.
 *
 * @param prisma - A client exposing the parent delegates.
 * @param model - The governed model being created.
 * @param data - The create payload (object or array).
 * @param ent - The caller's entitlement.
 * @returns `false` for a model with no parent rule, a payload naming no
 *   parent, or a parent outside the caller's write scope.
 */
export async function parentScopedCreateInScope(
  prisma: ParentScopePrismaClient,
  model: ScopedModel,
  data: unknown,
  ent: Entitlement
): Promise<boolean> {
  const parent = CREATE_PARENTS[model];
  if (!parent) return false;
  const items = Array.isArray(data) ? data : [data];
  if (items.length === 0) return false;
  const ids: string[] = [];
  for (const item of items) {
    if (item === null || typeof item !== 'object') return false;
    const id = readConnectId(item as Record<string, unknown>, parent.scalarField, parent.relationField);
    if (id === undefined) return false;
    ids.push(id);
  }
  const reader = prisma.adaConversation;
  for (const id of unique(ids)) {
    const row = await reader.findFirst({
      where: injectScopeWhere({ id }, buildWriteScopeWhere(parent.model, ent)),
      select: { id: true },
    });
    if (!row) return false;
  }
  return true;
}

/**
 * Whether a create/createMany/upsert payload is entirely within the caller's
 * entitlement. Accepts a single object or an array (createMany), requiring
 * every element to be in scope.
 *
 * @param model - The governed model.
 * @param data - The create payload (object or array).
 * @param ent - The caller's entitlement.
 * @returns `true` when every element lands in an entitled tenant.
 */
export function dataInScope(
  model: ScopedModel,
  data: unknown,
  ent: Entitlement
): boolean {
  if (Array.isArray(data)) {
    return data.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        singleDataInScope(model, item as Record<string, unknown>, ent)
    );
  }
  if (data === null || typeof data !== 'object') {
    // Absent/malformed payload cannot be proven in-scope → treat as out of scope.
    return false;
  }
  return singleDataInScope(model, data as Record<string, unknown>, ent);
}

// -----------------------------------------------------------------------------
// Access evaluation (shadow logging + enforce decision)
// -----------------------------------------------------------------------------

/**
 * The scoping decision for one governed operation:
 *
 *   - `allow`    — the caller-supplied filter already constrains the query
 *     within their entitlement (read), or the create payload is in scope;
 *     enforcement is a no-op and shadow mode logs nothing.
 *   - `restrict` — a read whose caller-supplied `where` does not prove it is
 *     within entitlement; enforce narrows results (shadow logs this).
 *   - `deny`     — a create/upsert whose payload targets a non-entitled tenant;
 *     enforce raises `FORBIDDEN` (shadow logs this).
 */
export type ScopeDecision = 'allow' | 'restrict' | 'deny';

/** The outcome of {@link evaluateAccess}. */
export interface AccessAssessment {
  readonly decision: ScopeDecision;
  /** Short machine-readable reason, for structured logs. */
  readonly reason: string;
}

/**
 * Extract the concrete string values a caller constrained a `where` field to,
 * supporting the scalar (`'x'`), `{ equals: 'x' }`, and `{ in: [...] }` forms.
 * Returns `undefined` when the field is unconstrained or uses a form we cannot
 * statically prove (in which case the caller is not treated as pre-scoped).
 */
function extractConstraint(
  where: WhereFragment | undefined,
  field: string
): string[] | undefined {
  if (!where) return undefined;
  const value = where[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return [value];
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.equals === 'string') return [obj.equals];
    if (Array.isArray(obj.in)) {
      const strings = obj.in.filter(
        (x): x is string => typeof x === 'string'
      );
      return strings.length === obj.in.length ? strings : undefined;
    }
  }
  return undefined;
}

/** Whether every value in `values` is a member of `allowed`. */
function isSubset(values: string[], allowed: readonly string[]): boolean {
  if (values.length === 0) return false;
  const set = new Set(allowed);
  return values.every((v) => set.has(v));
}

/**
 * Whether the caller-supplied `where` already constrains a read to rows within
 * their entitlement. Used only to decide whether shadow mode should log — it is
 * a conservative heuristic over top-level fields: when it cannot prove the
 * query is pre-scoped it returns `false`, so enforce (which always injects the
 * scope) may narrow a query shadow flagged as `restrict`. It never produces a
 * false "already scoped" (which would hide a real cross-tenant access).
 */
function readAlreadyScoped(
  model: ScopedModel,
  where: WhereFragment | undefined,
  ent: Entitlement
): boolean {
  const inOrg = (field: string): boolean => {
    const c = extractConstraint(where, field);
    return c !== undefined && isSubset(c, ent.orgIds);
  };
  const inFund = (field: string): boolean => {
    const c = extractConstraint(where, field);
    return c !== undefined && isSubset(c, ent.fundIds);
  };
  const isSelf = (field: string): boolean => {
    const c = extractConstraint(where, field);
    return c !== undefined && c.length === 1 && c[0] === ent.userId;
  };
  switch (model) {
    case 'Organization':
      return inOrg('id');
    case 'OrgMembership':
      return inOrg('organizationId') || isSelf('userId');
    case 'Fund':
      return inFund('id') || inOrg('organizationId');
    case 'FundAssignment':
      return inFund('fundId') || isSelf('userId');
    case 'BrokerageAccount':
      return inFund('fundId');
    case 'NotificationEvent':
      return inOrg('orgId') || inFund('fundId') || isSelf('actorUserId');
    case 'NotificationDelivery':
      return isSelf('recipientUserId');
    case 'NotificationPreference':
    case 'PushSubscription':
    case 'UserTotp':
      return isSelf('userId');
    case 'Follow':
      return isSelf('userId') || compoundIsSelf(where, 'userId_fundId_targetKind_targetId', ent.userId);
    case 'AdaConversation':
      return isSelf('userId');
    case 'AutoFollowRule':
    case 'DeskDecision':
      return inFund('fundId');
    case 'FeatureFlagOverride':
      return isSelf('userId') || inOrg('organizationId');
    case 'AdaMessage':
      return false;
    case 'Strategy':
      return inFund('fundId');
    case 'RoleAssignment':
      return inOrg('organizationId');
    case 'AuditorGrant':
      return inOrg('officeOrganizationId');
    case 'EntityGroup':
      return inOrg('officeId');
    case 'Investor':
    case 'Holding':
    case 'InvestorTransaction':
    case 'InvestorDocument':
    case 'TaxDocument':
    case 'HolderAccount':
    case 'Approval':
    case 'ApprovalDecision':
    case 'FundDealingState':
    case 'HolderFreeze':
    case 'ShareClass':
    case 'FundTermsVersion':
    case 'PolicyVersion':
    case 'PolicyAllocationRange':
    case 'ApprovalMatrixRule':
    case 'Absence':
    case 'Proposal':
    case 'CashBalance':
    case 'OfficePause':
      // Always enforced: the scope is injected whatever this says.
      return false;
  }
}

/** Whether a compound unique selector in `where` names the caller as its `userId`. */
function compoundIsSelf(where: WhereFragment | undefined, compound: string, userId: string): boolean {
  const key = where?.[compound];
  if (key === null || typeof key !== 'object') return false;
  return (key as Record<string, unknown>).userId === userId;
}

/**
 * Evaluate the scoping decision for one governed operation. Pure: it inspects
 * the args but does not mutate them and performs no I/O.
 *
 * @param field - The classified governed field.
 * @param args - The resolver args (`where` and/or `data`).
 * @param ent - The caller's entitlement.
 * @returns The {@link AccessAssessment}.
 */
export function evaluateAccess(
  field: GovernedField,
  args: { where?: unknown; data?: unknown; create?: unknown },
  ent: Entitlement
): AccessAssessment {
  const where =
    args.where && typeof args.where === 'object'
      ? (args.where as WhereFragment)
      : undefined;

  if (field.opKind === 'whereScope') {
    return readAlreadyScoped(field.model, where, ent)
      ? { decision: 'allow', reason: 'where_within_entitlement' }
      : { decision: 'restrict', reason: 'where_not_proven_in_scope' };
  }

  if (field.opKind === 'createScope') {
    return dataInScope(field.model, args.data, ent)
      ? { decision: 'allow', reason: 'create_data_in_scope' }
      : { decision: 'deny', reason: 'create_data_out_of_scope' };
  }

  // upsertScope: verify the create payload AND require the where be pre-scoped
  // (the update path is additionally hardened by where-injection at enforce).
  // An always-enforced model is never run unscoped, so its where-injection is
  // guaranteed and carries the update side on its own: a `where` naming a row
  // outside the caller's scope matches nothing and the upsert falls through to
  // the create, which must be in scope. That lets a user upsert by a natural
  // key the scope fragment does not name (a push subscription's `endpoint`).
  const createInScope = dataInScope(field.model, args.create, ent);
  if (isAlwaysEnforced(field.model)) {
    return createInScope
      ? { decision: 'allow', reason: 'upsert_create_in_scope_where_injected' }
      : { decision: 'deny', reason: 'upsert_create_out_of_scope' };
  }
  const whereScoped = readAlreadyScoped(field.model, where, ent);
  if (createInScope && whereScoped) {
    return { decision: 'allow', reason: 'upsert_in_scope' };
  }
  return {
    decision: 'deny',
    reason: createInScope ? 'upsert_where_not_in_scope' : 'upsert_create_out_of_scope',
  };
}
