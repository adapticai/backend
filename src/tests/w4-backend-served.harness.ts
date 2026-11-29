/**
 * The Wave 4 backend surface on the served schema, against a real Postgres
 * built from the migration history: the schema as src/server.ts assembles it
 * (generated resolvers, the custom resolvers, the global middlewares, the
 * mutation guard and the authorization checker), executed with a service, an
 * admin and a user principal.
 *
 * Item 1, the approvals settle: who may call `decideApproval`; the refusals
 * it and the generated writes answer, with the invariant in
 * `extensions.reason`; what the production error sanitizer keeps of them.
 *
 * Needs `W4_SERVED_DATABASE_URL`. Output is printed between `<<<RESULTS>>>`
 * and `<<<END>>>`.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { buildSchema } from 'type-graphql';
import { graphql, GraphQLError, type GraphQLSchema } from 'graphql';

import { resolvers } from '../generated/typegraphql-prisma';
import {
  withoutServerOnlyResolvers,
  withoutServerOnlySchemaSurface,
} from '../config/server-only-models';
import {
  AllocatorAccessResolver,
  ApprovalDecisionResolver,
} from '../resolvers/custom';
import { createCredentialFieldGuardMiddleware } from '../middleware/credential-field-guard';
import { createTenancyScopingMiddleware } from '../middleware/tenancy-scoping';
import { installMutationAuthGuard } from '../middleware/mutation-auth-guard';
import { createDecisionInvariantErrorsMiddleware } from '../middleware/decision-invariant-errors';
import { cortexAuthChecker } from '../auth/cortex-auth-checker';
import { applyCortexAuthorizationMap } from '../auth/authorization-map';
import { createErrorSanitizer } from '../plugins/error-sanitizer';
import type { BackendPrincipal } from '../auth/token-verifier';

interface StepResult {
  data: unknown;
  errors: string[];
  codes: string[];
  reasons: Array<string | null>;
  /** Each error's extensions as the production error sanitizer serves them. */
  served: Array<Record<string, unknown> | undefined>;
}

async function run(
  schema: GraphQLSchema,
  prisma: PrismaClient,
  principal: BackendPrincipal | null,
  source: string,
  variableValues: Record<string, unknown> = {}
): Promise<StepResult> {
  const result = await graphql({
    schema,
    source,
    variableValues,
    contextValue: { prisma, principal },
  });
  const errors = result.errors ?? [];
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const format = createErrorSanitizer();
  const served = errors.map(
    (error: GraphQLError) =>
      format({ message: error.message, extensions: error.extensions }, error)
        .extensions as Record<string, unknown> | undefined
  );
  process.env.NODE_ENV = previous;
  return {
    data: result.data ?? null,
    errors: errors.map((error) => error.message),
    codes: errors.map((error) => String(error.extensions?.code ?? '')),
    reasons: errors.map((error) =>
      typeof error.extensions?.reason === 'string'
        ? error.extensions.reason
        : null
    ),
    served,
  };
}

const DECIDE = `
  mutation Decide($approvalId: ID!, $deciderId: ID!, $verdict: ApprovalVerdict!, $reason: String!, $step: Int) {
    decideApproval(approvalId: $approvalId, deciderId: $deciderId, verdict: $verdict, reason: $reason, step: $step) {
      approval { id state decidedAt }
      decision { id step verdict at }
      settled
    }
  }
`;

const CREATE_DECISION = `
  mutation Create($data: ApprovalDecisionCreateInput!) { createOneApprovalDecision(data: $data) { id step } }
`;

const SETTLE = `
  mutation Settle($id: String!, $data: ApprovalUpdateInput!) { updateOneApproval(where: { id: $id }, data: $data) { id state } }
`;

const READ = `
  query Read($id: String!) { approval(where: { id: $id }) { id state decisions(orderBy: [{ at: asc }]) { verdict step source } } }
`;

async function main(): Promise<void> {
  const url = process.env.W4_SERVED_DATABASE_URL;
  if (!url) throw new Error('W4_SERVED_DATABASE_URL is not set');
  delete process.env.MUTATION_AUTH_MODE;
  delete process.env.MUTATION_AUTH_ENFORCE_MODELS;
  delete process.env.TENANCY_SCOPING_MODE;
  delete process.env.CORTEX_AUTHCHECKER_ENFORCE;

  const prisma = new PrismaClient({ datasourceUrl: url });
  applyCortexAuthorizationMap();
  const schema = withoutServerOnlySchemaSurface(
    await buildSchema({
      resolvers: [
        ...withoutServerOnlyResolvers(resolvers),
        AllocatorAccessResolver,
        ApprovalDecisionResolver,
      ],
      validate: false,
      globalMiddlewares: [
        createCredentialFieldGuardMiddleware(),
        createTenancyScopingMiddleware(),
        createDecisionInvariantErrorsMiddleware(),
      ],
      authChecker: cortexAuthChecker,
    })
  );
  installMutationAuthGuard(schema);

  const tag = randomUUID().slice(0, 8);
  const steps: Record<string, StepResult> = {};
  const facts: Record<string, unknown> = {};
  const SERVICE: BackendPrincipal = { kind: 'server', sub: 'platform:w4' };

  const [owen, pat, cora, rita] = await Promise.all(
    ['owen', 'pat', 'cora', 'rita'].map((who) =>
      prisma.user.create({ data: { email: `w4-${who}-${tag}@example.test` } })
    )
  );
  const USER: BackendPrincipal = { kind: 'user', sub: pat.id, roles: [] };
  const ADMIN: BackendPrincipal = {
    kind: 'admin',
    sub: owen.id,
    roles: ['admin'],
  };
  const manager = await prisma.organization.create({
    data: {
      name: `Manager ${tag}`,
      slug: `w4-manager-${tag}`,
      kind: 'MANAGER',
    },
  });
  await prisma.orgMembership.createMany({
    data: [
      { organizationId: manager.id, userId: owen.id, role: 'OWNER' },
      { organizationId: manager.id, userId: pat.id, role: 'PORTFOLIO_MANAGER' },
    ],
  });
  const approval = (steps_: number): Promise<{ id: string }> =>
    prisma.approval.create({
      data: {
        organizationId: manager.id,
        workspace: 'STRATEGY',
        kind: 'strategy.go_live',
        objectType: 'Strategy',
        objectId: randomUUID(),
        requesterId: rita.id,
        reason: 'go live',
        consequence: 'it trades',
        need: Array.from({ length: steps_ }, () => ({
          roles: ['portfolio_manager'],
        })),
      },
      select: { id: true },
    });

  const one = await approval(1);
  const two = await approval(2);
  const legacy = await approval(1);
  facts.ids = {
    one: one.id,
    two: two.id,
    legacy: legacy.id,
    pat: pat.id,
    cora: cora.id,
    owen: owen.id,
  };

  const decideVars = (
    approvalId: string,
    deciderId: string,
    verdict: 'APPROVE' | 'REFUSE',
    step: number | null
  ): Record<string, unknown> => ({
    approvalId,
    deciderId,
    verdict,
    reason: `${verdict.toLowerCase()} by test`,
    step,
  });

  // Who may call it.
  steps.userDecides = await run(
    schema,
    prisma,
    USER,
    DECIDE,
    decideVars(one.id, pat.id, 'APPROVE', 0)
  );
  steps.adminDecides = await run(
    schema,
    prisma,
    ADMIN,
    DECIDE,
    decideVars(one.id, owen.id, 'APPROVE', 0)
  );
  steps.anonymousDecides = await run(
    schema,
    prisma,
    null,
    DECIDE,
    decideVars(one.id, pat.id, 'APPROVE', 0)
  );
  steps.afterRefusedCallers = await run(schema, prisma, SERVICE, READ, {
    id: one.id,
  });

  // The service's decisions and the reasons it is refused with.
  steps.requesterDecides = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(one.id, rita.id, 'APPROVE', 0)
  );
  steps.approveNoStep = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(one.id, pat.id, 'APPROVE', null)
  );
  steps.approveOutOfRange = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(two.id, pat.id, 'APPROVE', 2)
  );
  steps.approveOne = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(one.id, pat.id, 'APPROVE', 0)
  );
  steps.decideDecided = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(one.id, cora.id, 'REFUSE', null)
  );
  steps.twoStep0 = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(two.id, pat.id, 'APPROVE', 0)
  );
  steps.twoStep0Again = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(two.id, cora.id, 'APPROVE', 0)
  );
  steps.twoStep1 = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(two.id, cora.id, 'APPROVE', 1)
  );
  steps.unknownApproval = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars(randomUUID(), pat.id, 'APPROVE', 0)
  );
  steps.malformedApproval = await run(
    schema,
    prisma,
    SERVICE,
    DECIDE,
    decideVars('not-a-uuid', pat.id, 'APPROVE', 0)
  );

  // The generated writes keep working, and meet the new invariants by name.
  steps.legacyApprove = await run(schema, prisma, SERVICE, CREATE_DECISION, {
    data: {
      approval: { connect: { id: legacy.id } },
      userId: pat.id,
      verdict: 'APPROVE',
      reason: '',
      source: 'PERSON',
    },
  });
  steps.legacyRefuse = await run(schema, prisma, SERVICE, CREATE_DECISION, {
    data: {
      approval: { connect: { id: legacy.id } },
      userId: cora.id,
      verdict: 'REFUSE',
      reason: 'no',
      source: 'PERSON',
      step: 0,
    },
  });
  steps.legacySettleApproved = await run(schema, prisma, SERVICE, SETTLE, {
    id: legacy.id,
    data: {
      state: { set: 'APPROVED' },
      decidedAt: { set: new Date().toISOString() },
    },
  });
  steps.legacySettleRefused = await run(schema, prisma, SERVICE, SETTLE, {
    id: legacy.id,
    data: {
      state: { set: 'REFUSED' },
      decidedAt: { set: new Date().toISOString() },
    },
  });
  const three = await approval(2);
  steps.legacyStep0 = await run(schema, prisma, SERVICE, CREATE_DECISION, {
    data: {
      approval: { connect: { id: three.id } },
      userId: pat.id,
      verdict: 'APPROVE',
      reason: '',
      source: 'PERSON',
      step: 0,
    },
  });
  steps.legacyStep0Again = await run(schema, prisma, SERVICE, CREATE_DECISION, {
    data: {
      approval: { connect: { id: three.id } },
      userId: cora.id,
      verdict: 'APPROVE',
      reason: '',
      source: 'PERSON',
      step: 0,
    },
  });
  steps.legacyStepOut = await run(schema, prisma, SERVICE, CREATE_DECISION, {
    data: {
      approval: { connect: { id: three.id } },
      userId: owen.id,
      verdict: 'APPROVE',
      reason: '',
      source: 'PERSON',
      step: 7,
    },
  });
  steps.userCreatesDecision = await run(schema, prisma, USER, CREATE_DECISION, {
    data: {
      approval: { connect: { id: three.id } },
      userId: pat.id,
      verdict: 'REFUSE',
      reason: '',
      source: 'PERSON',
    },
  });

  steps.readOne = await run(schema, prisma, SERVICE, READ, { id: one.id });
  steps.readTwo = await run(schema, prisma, SERVICE, READ, { id: two.id });
  steps.readLegacy = await run(schema, prisma, SERVICE, READ, {
    id: legacy.id,
  });
  steps.readThree = await run(schema, prisma, SERVICE, READ, { id: three.id });

  // Item 2: share classes and fund terms. Read by the fund organisation's
  // members and its in-force role holders; not by an assignment to the fund
  // alone, an ended role, another organisation or no identity.
  const [ova, exa, asa, mal] = await Promise.all(
    ['ova', 'exa', 'asa', 'mal'].map((who) => prisma.user.create({ data: { email: `w4-${who}-${tag}@example.test` } }))
  );
  const other = await prisma.organization.create({ data: { name: `Other ${tag}`, slug: `w4-other-${tag}`, kind: 'MANAGER' } });
  await prisma.orgMembership.create({ data: { organizationId: other.id, userId: mal.id, role: 'OWNER' } });
  const fund = await prisma.fund.create({ data: { name: `Fund ${tag}`, slug: `w4-fund-${tag}`, organizationId: manager.id } });
  const otherFund = await prisma.fund.create({ data: { name: `Other fund ${tag}`, slug: `w4-ofund-${tag}`, organizationId: other.id } });
  await prisma.fundAssignment.create({ data: { fundId: fund.id, userId: asa.id, role: 'ANALYST' } });
  const DAY_MS = 86_400_000;
  const now = Date.now();
  await prisma.roleAssignment.createMany({
    data: [
      { organizationId: manager.id, userId: ova.id, role: 'OVERSIGHT', workspace: 'FUND', scopeType: 'ORGANIZATION', startsAt: new Date(now - DAY_MS), grantedById: owen.id },
      { organizationId: manager.id, userId: exa.id, role: 'OVERSIGHT', workspace: 'FUND', scopeType: 'ORGANIZATION', startsAt: new Date(now - 3 * DAY_MS), endsAt: new Date(now - DAY_MS), grantedById: owen.id },
    ],
  });
  const classA = await prisma.shareClass.create({
    data: { fundId: fund.id, code: 'A', name: 'Class A', currency: 'USD', nav: '101.2500000001', navDate: new Date(now), managementFeeBps: 150, minInitial: '100000' },
  });
  await prisma.shareClass.create({ data: { fundId: otherFund.id, code: 'A', name: 'Other A', currency: 'EUR' } });
  await prisma.fundTermsVersion.create({
    data: { fundId: fund.id, version: 1, effectiveFrom: new Date(now), dealingFrequency: 'MONTHLY', cutOffLocalTime: '17:00', noticeDays: 30, gate: '0.25' },
  });
  await prisma.fundTermsVersion.create({
    data: { fundId: fund.id, shareClassId: classA.id, version: 1, effectiveFrom: new Date(now), dealingFrequency: 'WEEKLY', dealingWeekday: 3 },
  });
  await prisma.fundTermsVersion.create({ data: { fundId: otherFund.id, version: 1, effectiveFrom: new Date(now), dealingFrequency: 'DAILY' } });
  const legacyInvestor = await prisma.investor.create({ data: { name: 'Pre class LP', organizationId: manager.id } });
  const legacyHolding = await prisma.holding.create({ data: { investorId: legacyInvestor.id, fundId: fund.id, units: '5' } });
  facts.item2 = { fund: fund.id, otherFund: otherFund.id, classA: classA.id, legacyHolding: legacyHolding.id };

  const CLASSES = `query { shareClasses(orderBy: [{ code: asc }]) { id fundId code currency status nav navDate managementFeeBps minInitial } }`;
  const TERMS = `query { fundTermsVersions(orderBy: [{ createdAt: asc }]) { id fundId shareClassId version dealingFrequency dealingWeekday cutOffLocalTime noticeDays gate } }`;
  const asUser = (user: { id: string }): BackendPrincipal => ({ kind: 'user', sub: user.id, roles: [] });
  for (const [who, principal] of [
    ['owner', asUser(owen)],
    ['pm', asUser(pat)],
    ['role', asUser(ova)],
    ['ended', asUser(exa)],
    ['assignee', asUser(asa)],
    ['outsider', asUser(mal)],
    ['anonymous', null],
  ] as const) {
    steps[`classes_${who}`] = await run(schema, prisma, principal, CLASSES);
    steps[`terms_${who}`] = await run(schema, prisma, principal, TERMS);
  }
  steps.classByIdOutsider = await run(schema, prisma, asUser(mal), `query($id: String!) { shareClass(where: { id: $id }) { id } }`, { id: classA.id });
  steps.classCountOutsider = await run(schema, prisma, asUser(mal), `query { aggregateShareClass { _count { _all } } }`);
  steps.userCreatesClass = await run(schema, prisma, asUser(owen), `mutation($data: ShareClassCreateInput!) { createOneShareClass(data: $data) { id } }`, {
    data: { fund: { connect: { id: fund.id } }, code: 'B', name: 'B', currency: 'USD' },
  });
  steps.userUpdatesTerms = await run(schema, prisma, asUser(owen), `mutation($id: String!) { updateManyFundTermsVersion(where: { fundId: { equals: $id } }, data: { noticeDays: { set: 1 } }) { count } }`, { id: fund.id });
  steps.serviceCreatesClass = await run(schema, prisma, SERVICE, `mutation($data: ShareClassCreateInput!) { createOneShareClass(data: $data) { id code status } }`, {
    data: { fund: { connect: { id: fund.id } }, code: 'I', name: 'Institutional', currency: 'USD' },
  });
  steps.holdingClassNull = await run(schema, prisma, SERVICE, `query($id: String!) { holding(where: { id: $id }) { id shareClassId units } }`, { id: legacyHolding.id });
  steps.fundStageNull = await run(schema, prisma, SERVICE, `query($id: String!) { fund(where: { id: $id }) { id stage } }`, { id: fund.id });

  // Item 3: holder accounts. Read under the investor rule: within the
  // reader's entity scope in the owning office (a member's, an auditor
  // grant's), or by the members of the manager whose register the entity is
  // on; never through another root, relation or count.
  const [lea, olga, aud] = await Promise.all(
    ['lea', 'olga', 'aud'].map((who) => prisma.user.create({ data: { email: `w4-${who}-${tag}@example.test` } }))
  );
  const office = await prisma.organization.create({ data: { name: `Office ${tag}`, slug: `w4-office-${tag}`, kind: 'ALLOCATOR_OFFICE' } });
  const inv1 = await prisma.investor.create({ data: { name: 'Entity 1', organizationId: manager.id, officeOrganizationId: office.id } });
  const inv2 = await prisma.investor.create({ data: { name: 'Entity 2', organizationId: manager.id, officeOrganizationId: office.id } });
  await prisma.orgMembership.createMany({
    data: [
      { organizationId: office.id, userId: lea.id, role: 'INVESTMENT_LEAD', entityScopeIds: [inv1.id] },
      { organizationId: office.id, userId: olga.id, role: 'OWNER', entityScopeAll: true },
    ],
  });
  await prisma.auditorGrant.create({
    data: {
      officeOrganizationId: office.id,
      userId: aud.id,
      entityIds: [inv2.id],
      periodFrom: new Date(now - 30 * DAY_MS),
      periodTo: new Date(now),
      expiresAt: new Date(now + DAY_MS),
      grantedById: olga.id,
    },
  });
  const acc1 = await prisma.holderAccount.create({
    data: { investorId: inv1.id, fundId: fund.id, shareClassId: classA.id, status: 'OPEN', openedAt: new Date(now), registryRef: 'REG-1' },
  });
  const acc2 = await prisma.holderAccount.create({ data: { investorId: inv2.id, fundId: fund.id, status: 'PENDING' } });
  facts.item3 = { acc1: acc1.id, acc2: acc2.id, inv1: inv1.id, inv2: inv2.id, fund: fund.id, classA: classA.id };

  const ACCOUNTS = `query { holderAccounts(orderBy: [{ createdAt: asc }]) { id investorId fundId shareClassId status registryRef openedAt closedAt } }`;
  const ACCOUNT = `query($id: String!) { holderAccount(where: { id: $id }) { id } }`;
  const COUNT = `query { aggregateHolderAccount { _count { _all } } }`;
  const FUND_COUNT = `query($id: String!) { fund(where: { id: $id }) { id _count { holderAccounts } } }`;
  const CLASS_COUNT = `query($id: String!) { shareClass(where: { id: $id }) { id _count { holderAccounts } } }`;
  for (const [who, principal] of [
    ['pm', asUser(pat)],
    ['olga', asUser(olga)],
    ['lea', asUser(lea)],
    ['aud', asUser(aud)],
    ['role', asUser(ova)],
    ['assignee', asUser(asa)],
    ['outsider', asUser(mal)],
    ['anonymous', null],
  ] as const) {
    steps[`accounts_${who}`] = await run(schema, prisma, principal, ACCOUNTS);
    steps[`account2_${who}`] = await run(schema, prisma, principal, ACCOUNT, { id: acc2.id });
    steps[`accountCount_${who}`] = await run(schema, prisma, principal, COUNT);
    steps[`fundCount_${who}`] = await run(schema, prisma, principal, FUND_COUNT, { id: fund.id });
    steps[`classCount_${who}`] = await run(schema, prisma, principal, CLASS_COUNT, { id: classA.id });
  }
  steps.accountsByInvestorFilterLea = await run(
    schema,
    prisma,
    asUser(lea),
    `query($name: String!) { holderAccounts(where: { investor: { is: { name: { equals: $name } } } }) { id } }`,
    { name: 'Entity 2' }
  );
  steps.userCreatesAccount = await run(schema, prisma, asUser(olga), `mutation($data: HolderAccountCreateInput!) { createOneHolderAccount(data: $data) { id } }`, {
    data: { investor: { connect: { id: inv1.id } }, fund: { connect: { id: otherFund.id } } },
  });
  steps.holdingAccountNull = await run(schema, prisma, SERVICE, `query($id: String!) { holding(where: { id: $id }) { id holderAccountId } }`, { id: legacyHolding.id });
  // An account of an entity no office owns is not open to every reader.
  const accLegacy = await prisma.holderAccount.create({ data: { investorId: legacyInvestor.id, fundId: fund.id, status: 'PENDING' } });
  facts.item3 = { ...(facts.item3 as Record<string, string>), accLegacy: accLegacy.id };
  for (const [who, principal] of [
    ['pm', asUser(pat)],
    ['outsider', asUser(mal)],
    ['role', asUser(ova)],
    ['anonymous', null],
  ] as const) {
    steps[`accountLegacy_${who}`] = await run(schema, prisma, principal, ACCOUNT, { id: accLegacy.id });
  }
  // A user's nested write through the relations a transaction now carries.
  const tx = await prisma.investorTransaction.create({ data: { investorId: legacyInvestor.id, fundId: fund.id, type: 'SUBSCRIPTION' } });
  const UPDATE_TX = `mutation($id: String!, $data: InvestorTransactionUpdateInput!) { updateOneInvestorTransaction(where: { id: $id }, data: $data) { id shareClassId holderAccountId } }`;
  for (const [name, data] of [
    ['classConnect', { shareClass: { connect: { id: classA.id } } }],
    ['classCreate', { shareClass: { create: { fund: { connect: { id: fund.id } }, code: 'Z', name: 'Z', currency: 'USD' } } }],
    ['accountConnect', { holderAccount: { connect: { id: acc1.id } } }],
    ['accountCreate', { holderAccount: { create: { investor: { connect: { id: inv1.id } }, fund: { connect: { id: otherFund.id } } } } }],
  ] as const) {
    steps[`userTx_${name}`] = await run(schema, prisma, asUser(pat), UPDATE_TX, { id: tx.id, data });
    process.env.MUTATION_AUTH_MODE = 'enforce';
    steps[`userTxEnforce_${name}`] = await run(schema, prisma, asUser(pat), UPDATE_TX, { id: tx.id, data });
    delete process.env.MUTATION_AUTH_MODE;
  }
  steps.userTxPlain = await run(schema, prisma, asUser(pat), UPDATE_TX, { id: tx.id, data: { notes: { set: 'checked' } } });
  facts.txAfterUser = await prisma.investorTransaction.findUnique({ where: { id: tx.id }, select: { shareClassId: true, holderAccountId: true } });
  facts.classZ = await prisma.shareClass.count({ where: { fundId: fund.id, code: 'Z' } });

  // Every input field that could filter holder accounts from another root.
  const accountFilterInputs: string[] = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (!('getFields' in type) || type.name.startsWith('__') || type.name.startsWith('HolderAccount')) continue;
    if (!type.constructor.name.includes('InputObject')) continue;
    for (const field of Object.values((type as { getFields(): Record<string, { type: unknown }> }).getFields())) {
      if (/HolderAccount(ListRelationFilter|NullableRelationFilter|RelationFilter|ScalarRelationFilter|WhereInput)/.test(String(field.type)))
        accountFilterInputs.push(`${type.name}.${(field as unknown as { name: string }).name}`);
    }
  }
  facts.accountFilterInputs = accountFilterInputs.sort();

  // Item 4: the office's policy and authority. Read by its allocator roles
  // and auditors only.
  const [mem, offAud] = await Promise.all(
    ['mem', 'offaud'].map((who) => prisma.user.create({ data: { email: `w4-${who}-${tag}@example.test` } }))
  );
  await prisma.orgMembership.createMany({
    data: [
      { organizationId: office.id, userId: mem.id, role: 'MEMBER' },
      { organizationId: office.id, userId: offAud.id, role: 'AUDITOR' },
    ],
  });
  const policyMandate = await prisma.mandate.create({ data: { klass: 'RISK_POLICY', name: 'Investment policy', organizationId: office.id } });
  const policyMv = await prisma.mandateVersion.create({ data: { mandateId: policyMandate.id, versionLabel: 'v1', versionSeq: 1 } });
  const policy = await prisma.policyVersion.create({
    data: {
      mandateVersionId: policyMv.id,
      officeId: office.id,
      objectives: ['preserve capital'],
      maxDrawdownPct: '12.5',
      principalThreshold: '1000000',
      currency: 'USD',
      allocationRanges: { create: [{ assetClass: 'equity', minPct: '30', targetPct: '45', maxPct: '60' }] },
    },
  });
  const matrixMandate = await prisma.mandate.create({ data: { klass: 'APPROVAL_MATRIX', name: 'Authority', organizationId: office.id } });
  const matrixMv = await prisma.mandateVersion.create({ data: { mandateId: matrixMandate.id, versionLabel: 'v1', versionSeq: 1 } });
  await prisma.approvalMatrixRule.create({
    data: { mandateVersionId: matrixMv.id, officeId: office.id, action: 'commitment', maxAmount: '500000', currency: 'USD', approverRole: 'ALLOCATOR_PRINCIPAL', onDeadline: 'ESCALATE' },
  });
  await prisma.absence.create({
    data: { userId: olga.id, officeId: office.id, delegateUserId: lea.id, from: new Date(now), to: new Date(now + 7 * DAY_MS), limit: '100000', currency: 'USD' },
  });
  facts.item4 = { policy: policy.id, office: office.id };
  const GOVERNANCE = `query {
    policyVersions { id officeId objectives maxDrawdownPct principalThreshold currency allocationRanges { assetClass minPct targetPct maxPct } }
    policyAllocationRanges { id assetClass }
    approvalMatrixRules { id action maxAmount currency approverRole onDeadline }
    absences { id userId delegateUserId limit currency }
  }`;
  for (const [who, principal] of [
    ['olga', asUser(olga)],
    ['lea', asUser(lea)],
    ['offaud', asUser(offAud)],
    ['aud', asUser(aud)],
    ['mem', asUser(mem)],
    ['pm', asUser(pat)],
    ['outsider', asUser(mal)],
    ['anonymous', null],
  ] as const) {
    steps[`governance_${who}`] = await run(schema, prisma, principal, GOVERNANCE);
  }
  steps.userCreatesAbsence = await run(schema, prisma, asUser(olga), `mutation($data: AbsenceCreateInput!) { createOneAbsence(data: $data) { id } }`, {
    data: { userId: olga.id, office: { connect: { id: office.id } }, delegateUserId: lea.id, from: new Date(now).toISOString(), to: new Date(now + DAY_MS).toISOString() },
  });
  steps.serviceCreatesAbsence = await run(schema, prisma, SERVICE, `mutation($data: AbsenceCreateInput!) { createOneAbsence(data: $data) { id officeId } }`, {
    data: { userId: lea.id, office: { connect: { id: office.id } }, delegateUserId: olga.id, from: new Date(now).toISOString(), to: new Date(now + DAY_MS).toISOString() },
  });
  // The service books existing records to a class and an account (the Wave 5 writers).
  steps.serviceBooksHolding = await run(
    schema,
    prisma,
    SERVICE,
    `mutation($id: String!, $cls: String!, $acc: String!) { updateOneHolding(where: { id: $id }, data: { shareClass: { connect: { id: $cls } }, holderAccount: { connect: { id: $acc } } }) { id shareClassId holderAccountId } }`,
    { id: legacyHolding.id, cls: classA.id, acc: acc1.id }
  );
  steps.serviceOpensClassAccount = await run(
    schema,
    prisma,
    SERVICE,
    `mutation($inv: String!, $fund: String!, $cls: String!) { createOneHolderAccount(data: { investor: { connect: { id: $inv } }, fund: { connect: { id: $fund } }, shareClass: { connect: { id: $cls } } }) { id shareClassId status } }`,
    { inv: inv2.id, fund: fund.id, cls: classA.id }
  );
  steps.serviceUpdatesPolicy = await run(schema, prisma, SERVICE, `mutation($id: String!) { updateOnePolicyVersion(where: { id: $id }, data: { maxDrawdownPct: { set: "99" } }) { id } }`, { id: policy.id });

  // Item 5: proposals, read within the reader's entity scope in the office.
  const p1 = await prisma.proposal.create({
    data: { officeId: office.id, investorId: inv1.id, fromFundId: fund.id, fromAmount: '250000', toFundId: otherFund.id, toAmount: '250000', currency: 'USD', reasoning: 'rebalance', clauses: ['hold 12m'], alternatives: [] },
  });
  const p2 = await prisma.proposal.create({ data: { officeId: office.id, investorId: inv2.id, reasoning: 'trim', clauses: [], alternatives: [] } });
  const p0 = await prisma.proposal.create({ data: { officeId: office.id, reasoning: 'office-wide', clauses: [], alternatives: [] } });
  facts.item5 = { p1: p1.id, p2: p2.id, p0: p0.id };
  const PROPOSALS = `query { proposals(orderBy: [{ createdAt: asc }]) { id investorId fromAmount toAmount currency status clauses } aggregateProposal { _count { _all } } }`;
  for (const [who, principal] of [
    ['olga', asUser(olga)],
    ['lea', asUser(lea)],
    ['aud', asUser(aud)],
    ['mem', asUser(mem)],
    ['pm', asUser(pat)],
    ['outsider', asUser(mal)],
    ['anonymous', null],
  ] as const) {
    steps[`proposals_${who}`] = await run(schema, prisma, principal, PROPOSALS);
  }
  steps.proposalByIdLea = await run(schema, prisma, asUser(lea), `query($id: String!) { proposal(where: { id: $id }) { id } }`, { id: p2.id });
  steps.userCreatesProposal = await run(schema, prisma, asUser(olga), `mutation($data: ProposalCreateInput!) { createOneProposal(data: $data) { id } }`, {
    data: { officeId: office.id, reasoning: 'x', clauses: [], alternatives: [] },
  });
  steps.serviceProposalNoCurrency = await run(schema, prisma, SERVICE, `mutation($data: ProposalCreateInput!) { createOneProposal(data: $data) { id } }`, {
    data: { officeId: office.id, reasoning: 'x', clauses: [], alternatives: [], toAmount: '10' },
  });

  // Item 6: cash balances (entity scope in the office; never the manager)
  // and the office pause (allocator roles and auditors).
  const cash1 = await prisma.cashBalance.create({ data: { officeId: office.id, investorId: inv1.id, currency: 'USD', amount: '1200000.5', asOf: new Date(now), source: 'BANK_FEED' } });
  const cash2 = await prisma.cashBalance.create({ data: { officeId: office.id, investorId: inv2.id, currency: 'EUR', amount: '300', asOf: new Date(now), source: 'STATEMENT' } });
  const pause = await prisma.officePause.create({ data: { officeId: office.id, byUserId: olga.id, at: new Date(now), reason: 'policy review' } });
  facts.item6 = { cash1: cash1.id, cash2: cash2.id, pause: pause.id };
  const CASH = `query { cashBalances(orderBy: [{ currency: desc }]) { id investorId currency amount source } officePauses { id reason resumedAt } }`;
  for (const [who, principal] of [
    ['olga', asUser(olga)],
    ['lea', asUser(lea)],
    ['aud', asUser(aud)],
    ['offaud', asUser(offAud)],
    ['mem', asUser(mem)],
    ['pm', asUser(pat)],
    ['outsider', asUser(mal)],
    ['anonymous', null],
  ] as const) {
    steps[`cash_${who}`] = await run(schema, prisma, principal, CASH);
  }
  steps.userPauses = await run(schema, prisma, asUser(olga), `mutation($data: OfficePauseCreateInput!) { createOneOfficePause(data: $data) { id } }`, {
    data: { officeId: office.id, byUserId: olga.id, at: new Date(now).toISOString(), reason: 'x' },
  });
  steps.serviceSecondPause = await run(schema, prisma, SERVICE, `mutation($data: OfficePauseCreateInput!) { createOneOfficePause(data: $data) { id } }`, {
    data: { officeId: office.id, byUserId: lea.id, at: new Date(now).toISOString(), reason: 'again' },
  });

  // Counts of root-scoped records from another row.
  const ORG_COUNT = `query($id: String!) { organization(where: { id: $id }) { id _count { policyVersions absences approvalMatrixRules } } }`;
  steps.officeCountMember = await run(schema, prisma, asUser(mem), ORG_COUNT, { id: office.id });
  steps.officeCountService = await run(schema, prisma, SERVICE, ORG_COUNT, { id: office.id });
  steps.managerApprovalCountPm = await run(schema, prisma, asUser(pat), `query($id: String!) { organization(where: { id: $id }) { id _count { approvals } } }`, { id: manager.id });
  steps.fundClassCountPm = await run(schema, prisma, asUser(pat), `query($id: String!) { fund(where: { id: $id }) { id _count { shareClasses fundTermsVersions holderFreezes } } }`, { id: fund.id });
  steps.fundHoldingCountPm = await run(schema, prisma, asUser(pat), `query($id: String!) { fund(where: { id: $id }) { id _count { holdings } } }`, { id: fund.id });

  await prisma.$disconnect();
  process.stdout.write(
    `<<<RESULTS>>>${JSON.stringify({ steps, facts })}<<<END>>>\n`
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`harness failed: ${String(error)}\n`);
  process.exit(1);
});
