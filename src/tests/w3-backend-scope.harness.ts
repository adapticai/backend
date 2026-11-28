/**
 * Wave 3 backend reads and writes on the served schema, against a real
 * Postgres built from the migration history: the audit entry's organisation
 * and investor (through the Apollo pipeline and the audit plugin), the office
 * entity scope on the relation reads and counts that reach an entity's
 * records, the organisation read for a workspace-role holder, the approvals
 * model's invariants and read scope, and a fund's dealing state.
 *
 * Cast: a manager (MANAGER) with a fund, an allocator office (OFFICE) whose
 * entities 1 and 2 are on the manager's register, and a legacy investor no
 * office owns. Owen owns the manager; Pat is its portfolio manager; Cora its
 * compliance officer; Asa holds only a FundAssignment to the fund; Ova holds
 * only an in-force OVERSIGHT role in the manager; Exa held one that ended;
 * Lea is an investment lead of the office who sees entity 1 only; Mallory
 * belongs nowhere.
 *
 * Needs `W3_IT_DATABASE_URL`. Output is printed between `<<<RESULTS>>>` and
 * `<<<END>>>`; seeded rows are removed.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ApolloServer } from '@apollo/server';
import { PrismaClient } from '@prisma/client';
import { buildSchema } from 'type-graphql';
import {
  getNamedType,
  graphql,
  isInputObjectType,
  isObjectType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';

import { resolvers } from '../generated/typegraphql-prisma';
import {
  withoutServerOnlyResolvers,
  withoutServerOnlySchemaSurface,
} from '../config/server-only-models';
import { AllocatorAccessResolver } from '../resolvers/custom';
import { createCredentialFieldGuardMiddleware } from '../middleware/credential-field-guard';
import { createTenancyScopingMiddleware } from '../middleware/tenancy-scoping';
import { installMutationAuthGuard } from '../middleware/mutation-auth-guard';
import { createAuditLogPlugin } from '../middleware/audit-logger';
import { createDecisionInvariantErrorsMiddleware } from '../middleware/decision-invariant-errors';
import { cortexAuthChecker } from '../auth/cortex-auth-checker';
import { applyCortexAuthorizationMap } from '../auth/authorization-map';
import type { BackendPrincipal } from '../auth/token-verifier';
import { resolveAuditTenancy } from '../middleware/audit-record-tenancy';

interface StepResult {
  data: unknown;
  errors: string[];
  codes: string[];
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
  return {
    data: result.data ?? null,
    errors: (result.errors ?? []).map((error) => error.message),
    codes: (result.errors ?? []).map((error) =>
      String(error.extensions?.code ?? '')
    ),
  };
}

/** The database refusals a raw write may meet, by the name the migration gives them. */
const KNOWN_REFUSAL =
  /approval_[a-z_]+|Unique constraint failed|holder_freezes_active_key|approvals_amount_currency_check/;

/** A raw database write's outcome: the refusal's name, or `ok`. */
async function attempt(write: () => Promise<unknown>): Promise<string> {
  try {
    await write();
    return 'ok';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const known = message.match(KNOWN_REFUSAL);
    return known ? known[0] : message.slice(0, 300);
  }
}

/**
 * Every place a GraphQL field accepts `AuditLogWhereInput`, directly or inside
 * another input: `Type.field` for each field whose arguments reach it.
 */
function auditWhereReach(schema: GraphQLSchema): string[] {
  const reaches = new Map<string, boolean>();
  const reachesAuditWhere = (
    type: GraphQLNamedType,
    path: Set<string> = new Set()
  ): boolean => {
    if (type.name === 'AuditLogWhereInput') return true;
    if (!isInputObjectType(type)) return false;
    const known = reaches.get(type.name);
    if (known !== undefined) return known;
    if (path.has(type.name)) return false;
    path.add(type.name);
    const result = Object.values(type.getFields()).some((field) =>
      reachesAuditWhere(getNamedType(field.type), path)
    );
    path.delete(type.name);
    reaches.set(type.name, result);
    return result;
  };
  const places: string[] = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith('__')) continue;
    for (const field of Object.values(type.getFields())) {
      if (field.args.some((arg) => reachesAuditWhere(getNamedType(arg.type))))
        places.push(`${type.name}.${field.name}`);
    }
  }
  return places.sort();
}

const DAY_MS = 86_400_000;

async function main(): Promise<void> {
  const url = process.env.W3_IT_DATABASE_URL;
  if (!url) throw new Error('W3_IT_DATABASE_URL is not set');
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
  const apollo = new ApolloServer({
    schema,
    plugins: [createAuditLogPlugin()],
  });
  await apollo.start();

  const tag = randomUUID().slice(0, 8);
  const now = Date.now();
  const names = [
    'owen',
    'pat',
    'cora',
    'asa',
    'ova',
    'exa',
    'lea',
    'mallory',
  ] as const;
  const users = await Promise.all(
    names.map((who) =>
      prisma.user.create({ data: { email: `w3-${who}-${tag}@example.test` } })
    )
  );
  const [owen, pat, cora, asa, ova, exa, lea, mallory] = users;
  const manager = await prisma.organization.create({
    data: {
      name: `Manager ${tag}`,
      slug: `w3-manager-${tag}`,
      kind: 'MANAGER',
    },
  });
  const office = await prisma.organization.create({
    data: {
      name: `Office ${tag}`,
      slug: `w3-office-${tag}`,
      kind: 'ALLOCATOR_OFFICE',
    },
  });
  const orgIds = [manager.id, office.id];
  const userIds = users.map((u) => u.id);
  const steps: Record<string, StepResult> = {};
  const facts: Record<string, unknown> = {};

  try {
    const fund = await prisma.fund.create({
      data: {
        name: `Fund ${tag}`,
        slug: `w3-fund-${tag}`,
        organizationId: manager.id,
      },
    });
    const other = await prisma.fund.create({
      data: {
        name: `Other ${tag}`,
        slug: `w3-other-${tag}`,
        organizationId: manager.id,
      },
    });
    const inv1 = await prisma.investor.create({
      data: {
        name: 'Entity 1',
        organizationId: manager.id,
        officeOrganizationId: office.id,
      },
    });
    const inv2 = await prisma.investor.create({
      data: {
        name: 'Entity 2',
        organizationId: manager.id,
        officeOrganizationId: office.id,
      },
    });
    const legacy = await prisma.investor.create({
      data: { name: 'Legacy LP', organizationId: manager.id },
    });
    const h1 = await prisma.holding.create({
      data: { investorId: inv1.id, fundId: fund.id },
    });
    const h2 = await prisma.holding.create({
      data: { investorId: inv2.id, fundId: fund.id },
    });
    const hLegacy = await prisma.holding.create({
      data: { investorId: legacy.id, fundId: fund.id },
    });
    facts.ids = {
      manager: manager.id,
      office: office.id,
      fund: fund.id,
      other: other.id,
      inv1: inv1.id,
      inv2: inv2.id,
      legacy: legacy.id,
      h1: h1.id,
      h2: h2.id,
      hLegacy: hLegacy.id,
    };
    await prisma.orgMembership.createMany({
      data: [
        { organizationId: manager.id, userId: owen.id, role: 'OWNER' },
        {
          organizationId: manager.id,
          userId: pat.id,
          role: 'PORTFOLIO_MANAGER',
        },
        {
          organizationId: manager.id,
          userId: cora.id,
          role: 'COMPLIANCE_OFFICER',
        },
        {
          organizationId: office.id,
          userId: lea.id,
          role: 'INVESTMENT_LEAD',
          entityScopeIds: [inv1.id],
        },
      ],
    });
    await prisma.fundAssignment.create({
      data: { fundId: fund.id, userId: asa.id, role: 'VIEWER' },
    });
    await prisma.roleAssignment.createMany({
      data: [
        {
          organizationId: manager.id,
          userId: ova.id,
          role: 'OVERSIGHT',
          workspace: 'STRATEGY',
          scopeType: 'ORGANIZATION',
          startsAt: new Date(now - DAY_MS),
          grantedById: owen.id,
        },
        {
          organizationId: manager.id,
          userId: exa.id,
          role: 'OVERSIGHT',
          workspace: 'STRATEGY',
          scopeType: 'ORGANIZATION',
          startsAt: new Date(now - 3 * DAY_MS),
          endsAt: new Date(now - DAY_MS),
          grantedById: owen.id,
        },
      ],
    });

    const principal = (sub: string): BackendPrincipal => ({
      kind: 'user',
      sub,
      roles: [],
    });
    const P = {
      owen: principal(owen.id),
      pat: principal(pat.id),
      cora: principal(cora.id),
      asa: principal(asa.id),
      ova: principal(ova.id),
      exa: principal(exa.id),
      lea: principal(lea.id),
      mallory: principal(mallory.id),
    };
    const SERVICE: BackendPrincipal = { kind: 'server' };

    // --- Item 2: the audit entry's organisation and investor ---------------
    const audited = async (
      source: string,
      variables: Record<string, unknown>,
      actor: string = owen.id
    ): Promise<StepResult> => {
      const response = await apollo.executeOperation(
        { query: source, variables },
        { contextValue: { prisma, principal: SERVICE, user: { sub: actor } } }
      );
      const single =
        response.body.kind === 'single' ? response.body.singleResult : null;
      return {
        data: single?.data ?? null,
        errors: (single?.errors ?? []).map((error) => error.message),
        codes: (single?.errors ?? []).map((error) =>
          String(error.extensions?.code ?? '')
        ),
      };
    };
    steps['audit.fund'] = await audited(
      `mutation ($id: String!) { updateOneFund(where: { id: $id }, data: { description: { set: "w3" } }) { id } }`,
      { id: fund.id }
    );
    steps['audit.investor'] = await audited(
      `mutation ($id: String!) { updateOneInvestor(where: { id: $id }, data: { notes: { set: "w3" } }) { id } }`,
      { id: inv1.id }
    );
    steps['audit.holding'] = await audited(
      `mutation ($id: String!) { updateOneHolding(where: { id: $id }, data: { currency: { set: "EUR" } }) { id } }`,
      { id: h1.id }
    );
    steps['audit.many'] = await audited(
      `mutation ($org: String!) { updateManyFund(where: { organizationId: { equals: $org } }, data: { description: { set: "w3m" } }) { count } }`,
      { org: manager.id }
    );
    // Response keys are the caller's to choose: an alias must not name the
    // entry's record or organisation.
    steps['audit.aliasUuid'] = await audited(
      `mutation ($id: String!) { updateOneFund(where: { id: $id }, data: { description: { set: "a1" } }) { organizationId: id id } }`,
      { id: fund.id },
      exa.id
    );
    steps['audit.aliasText'] = await audited(
      `mutation ($id: String!) { updateOneFund(where: { id: $id }, data: { description: { set: "a2" } }) { id organizationId: name } }`,
      { id: fund.id },
      exa.id
    );
    steps['audit.aliasId'] = await audited(
      `mutation ($id: String!) { updateOneHolding(where: { id: $id }, data: { currency: { set: "GBP" } }) { id: fundId } }`,
      { id: h1.id },
      exa.id
    );
    facts.aliasRows = await prisma.auditLog.findMany({
      where: { userId: exa.id },
      select: { modelName: true, recordId: true, organizationId: true, investorId: true },
      orderBy: { timestamp: 'asc' },
    });
    facts.auditRows = await prisma.auditLog.findMany({
      where: { userId: owen.id },
      select: {
        modelName: true,
        operationName: true,
        organizationId: true,
        investorId: true,
      },
      orderBy: { timestamp: 'asc' },
    });
    steps['audit.filter'] = await run(
      schema,
      prisma,
      SERVICE,
      `query ($org: String!, $inv: String!, $user: String!) {
        byOrg: auditLogs(where: { organizationId: { equals: $org }, userId: { equals: $user } }, orderBy: [{ timestamp: asc }]) { modelName organizationId investorId }
        byInvestor: auditLogs(where: { investorId: { equals: $inv } }, orderBy: [{ timestamp: asc }]) { modelName }
      }`,
      { org: manager.id, inv: inv1.id, user: owen.id }
    );
    const AUDIT_CREATE = `mutation ($data: AuditLogCreateInput!) { createOneAuditLog(data: $data) { id } }`;
    const entry = (extra: Record<string, unknown>) => ({
      userId: mallory.id,
      operationType: 'CREATE',
      modelName: 'Fund',
      recordId: fund.id,
      changedFields: { name: { after: 'x' } },
      ...extra,
    });
    steps['audit.userSetsOrganization'] = await run(
      schema,
      prisma,
      P.mallory,
      AUDIT_CREATE,
      {
        data: entry({ organizationId: manager.id }),
      }
    );
    steps['audit.userSetsInvestor'] = await run(
      schema,
      prisma,
      P.mallory,
      AUDIT_CREATE,
      {
        data: entry({ investorId: inv1.id }),
      }
    );
    steps['audit.userPlain'] = await run(
      schema,
      prisma,
      P.mallory,
      AUDIT_CREATE,
      { data: entry({}) }
    );
    facts.malloryAuditRows = await prisma.auditLog.count({
      where: { userId: mallory.id },
    });
    facts.auditWhereReach = auditWhereReach(schema);

    // --- Item 3: the office entity scope on relation reads and counts ------
    const COUNT = `query ($org: String!, $fund: String!) {
      organizations(where: { id: { equals: $org } }) { id _count { investors } }
      funds(where: { id: { equals: $fund } }) { id _count { holdings } }
    }`;
    for (const who of ['lea', 'mallory', 'owen'] as const) {
      steps[`count.${who}`] = await run(schema, prisma, P[who], COUNT, {
        org: manager.id,
        fund: fund.id,
      });
    }
    steps['count.anonymous'] = await run(schema, prisma, null, COUNT, {
      org: manager.id,
      fund: fund.id,
    });
    steps['count.service'] = await run(schema, prisma, SERVICE, COUNT, {
      org: manager.id,
      fund: fund.id,
    });
    const HOLDINGS = `query ($fund: String!) {
      funds(where: { id: { equals: $fund } }) { id holdings(orderBy: [{ createdAt: asc }]) { id investorId investor { id } } }
    }`;
    for (const who of ['asa', 'lea', 'owen'] as const) {
      steps[`fundHoldings.${who}`] = await run(
        schema,
        prisma,
        P[who],
        HOLDINGS,
        { fund: fund.id }
      );
    }
    steps['fundHoldings.service'] = await run(
      schema,
      prisma,
      SERVICE,
      HOLDINGS,
      { fund: fund.id }
    );

    // A relation filter tests only the rows the reader may see: Lea sees
    // entity 1 and the legacy investor, never entity 2.
    const byFilter = `query ($where: FundWhereInput) { funds(where: $where) { id } }`;
    const onFund = (holdings: Record<string, unknown>): Record<string, unknown> => ({
      id: { equals: fund.id },
      holdings,
    });
    const named = (name: string): Record<string, unknown> => ({ investor: { is: { name: { equals: name } } } });
    const filterProbes: Record<string, Record<string, unknown>> = {
      someHidden: onFund({ some: named('Entity 2') }),
      someVisible: onFund({ some: named('Entity 1') }),
      someLegacy: onFund({ some: named('Legacy LP') }),
      noneHidden: onFund({ none: named('Entity 2') }),
      noneVisible: onFund({ none: named('Entity 1') }),
      everyNotHidden: onFund({ every: { investor: { isNot: { name: { equals: 'Entity 2' } } } } }),
      everyNotVisible: onFund({ every: { investor: { isNot: { name: { equals: 'Entity 1' } } } } }),
    };
    for (const [key, filter] of Object.entries(filterProbes)) {
      steps[`filter.${key}.lea`] = await run(schema, prisma, P.lea, byFilter, { where: filter });
      steps[`filter.${key}.service`] = await run(schema, prisma, SERVICE, byFilter, { where: filter });
    }
    // From an investor-scoped root, back round through the fund to a hidden entity.
    steps['filter.roundTrip.lea'] = await run(
      schema,
      prisma,
      P.lea,
      `query ($inv: String!) { investors(where: { id: { equals: $inv }, holdings: { some: { fund: { is: { holdings: { some: { investor: { is: { name: { equals: "Entity 2" } } } } } } } } } }) { id } }`,
      { inv: inv1.id }
    );
    steps['filter.orderByCount.lea'] = await run(
      schema,
      prisma,
      P.lea,
      `query { funds(orderBy: [{ holdings: { _count: desc } }], take: 1) { id } }`
    );

    // The organisation read for a workspace-role holder, under enforcement.
    process.env.TENANCY_SCOPING_MODE = 'enforce';
    const ORG_READ = `query ($org: String!) {
      organizations(where: { id: { equals: $org } }) { id name }
      funds(where: { organizationId: { equals: $org } }, orderBy: [{ name: asc }]) { id }
      orgMemberships(where: { organizationId: { equals: $org } }) { id }
    }`;
    for (const who of ['ova', 'exa', 'mallory', 'owen'] as const) {
      steps[`orgRead.${who}`] = await run(schema, prisma, P[who], ORG_READ, {
        org: manager.id,
      });
    }
    // What a reader follows from an organisation or fund row they are not a
    // member of: the role holder's organisation, the assignee's fund's.
    const DEEP_ORG = `query ($org: String!) {
      organizations(where: { id: { equals: $org } }) {
        id members { userId role } investors { id name } _count { investors members }
        funds(orderBy: [{ name: asc }]) { id assignments { userId } holdings { investorId } _count { holdings } manager { id } }
      }
    }`;
    const DEEP_FUND = `query ($fund: String!) {
      funds(where: { id: { equals: $fund } }) {
        id assignments { userId }
        organization { id members { userId } investors { id } funds(orderBy: [{ name: asc }]) { id } _count { members } }
      }
    }`;
    for (const who of ['ova', 'owen'] as const) {
      steps[`deepOrg.${who}`] = await run(schema, prisma, P[who], DEEP_ORG, { org: manager.id });
    }
    for (const who of ['asa', 'owen'] as const) {
      steps[`deepFund.${who}`] = await run(schema, prisma, P[who], DEEP_FUND, { fund: fund.id });
    }
    steps['orgWrite.ova'] = await run(
      schema,
      prisma,
      P.ova,
      `mutation ($org: String!) { updateOneOrganization(where: { id: $org }, data: { name: { set: "taken" } }) { id } }`,
      { org: manager.id }
    );
    steps['fundWrite.ova'] = await run(
      schema,
      prisma,
      P.ova,
      `mutation ($fund: String!) { updateOneFund(where: { id: $fund }, data: { description: { set: "taken" } }) { id } }`,
      { fund: fund.id }
    );
    delete process.env.TENANCY_SCOPING_MODE;
    // Shadow (the default) serves what it served before: it only logs.
    steps['deepOrg.ova.shadow'] = await run(schema, prisma, P.ova, DEEP_ORG, { org: manager.id });
    steps['deepFund.asa.shadow'] = await run(schema, prisma, P.asa, DEEP_FUND, { fund: fund.id });
    facts.afterOvaWrites = {
      organization: (
        await prisma.organization.findUniqueOrThrow({
          where: { id: manager.id },
        })
      ).name,
      fund: (await prisma.fund.findUniqueOrThrow({ where: { id: fund.id } }))
        .description,
    };

    // --- Item 4: one approvals model -----------------------------------------
    const APPROVAL_CREATE = `mutation ($data: ApprovalCreateInput!) { createOneApproval(data: $data) { id amount currency state } }`;
    const approvalData = (
      workspace: string,
      org: string,
      extra: Record<string, unknown> = {}
    ) => ({
      organization: { connect: { id: org } },
      workspace,
      kind: 'go_live',
      objectType: 'Strategy',
      objectId: `obj-${workspace}-${String(extra.investorId ?? 'none')}`,
      requesterId: pat.id,
      reason: 'ready',
      consequence: 'goes live',
      need: [{ roles: ['portfolio_manager'] }],
      ...extra,
    });
    const created: Record<string, string> = {};
    const toCreate: Array<[string, string, string, Record<string, unknown>]> = [
      [
        'strategy',
        'STRATEGY',
        manager.id,
        { amount: '1234567.0123456789', currency: 'USD' },
      ],
      ['fund', 'FUND', manager.id, {}],
      ['organisation', 'ORGANISATION', manager.id, {}],
      ['officeOpen', 'ALLOCATOR', office.id, {}],
      ['officeEntity2', 'ALLOCATOR', office.id, { investorId: inv2.id }],
      ['officeEntity1', 'ALLOCATOR', office.id, { investorId: inv1.id }],
    ];
    for (const [key, workspace, org, extra] of toCreate) {
      const step = await run(schema, prisma, SERVICE, APPROVAL_CREATE, {
        data: approvalData(workspace, org, extra),
      });
      steps[`approval.create.${key}`] = step;
      created[key] =
        (step.data as { createOneApproval?: { id: string } } | null)
          ?.createOneApproval?.id ?? '';
    }
    facts.approvals = created;
    steps['approval.userCreate'] = await run(
      schema,
      prisma,
      P.owen,
      APPROVAL_CREATE,
      {
        data: approvalData('STRATEGY', manager.id),
      }
    );
    steps['approval.amountCurrencyMismatch'] = await run(
      schema,
      prisma,
      SERVICE,
      APPROVAL_CREATE,
      {
        data: approvalData('FUND', manager.id, { amount: '1.5' }),
      }
    );

    const DECIDE = `mutation ($data: ApprovalDecisionCreateInput!) { createOneApprovalDecision(data: $data) { id } }`;
    const decision = (
      approvalId: string,
      userId: string | null,
      extra: Record<string, unknown> = {}
    ) => ({
      approval: { connect: { id: approvalId } },
      ...(userId === null ? {} : { userId }),
      verdict: 'APPROVE',
      reason: '',
      source: userId === null ? 'DEADLINE' : 'PERSON',
      ...extra,
    });
    steps['decide.requester'] = await run(schema, prisma, SERVICE, DECIDE, {
      data: decision(created.strategy, pat.id),
    });
    steps['decide.owen'] = await run(schema, prisma, SERVICE, DECIDE, {
      data: decision(created.strategy, owen.id),
    });
    steps['decide.owenAgain'] = await run(schema, prisma, SERVICE, DECIDE, {
      data: decision(created.strategy, owen.id, { verdict: 'REFUSE' }),
    });
    steps['decide.userWrites'] = await run(schema, prisma, P.owen, DECIDE, {
      data: decision(created.fund, owen.id),
    });
    steps['approval.decide'] = await run(
      schema,
      prisma,
      SERVICE,
      `mutation ($id: String!) { updateOneApproval(where: { id: $id }, data: { state: { set: APPROVED } }) { id state } }`,
      { id: created.strategy }
    );
    steps['decide.afterDecided'] = await run(schema, prisma, SERVICE, DECIDE, {
      data: decision(created.strategy, cora.id),
    });
    steps['approval.reopen'] = await run(
      schema,
      prisma,
      SERVICE,
      `mutation ($id: String!) { updateOneApproval(where: { id: $id }, data: { state: { set: PENDING } }) { id state } }`,
      { id: created.strategy }
    );
    // A decision names no organisation itself: its entry takes its approval's.
    steps['audit.decision'] = await audited(DECIDE, { data: decision(created.officeEntity2, owen.id) }, exa.id);
    facts.decisionAuditRows = await prisma.auditLog.findMany({
      where: { userId: exa.id, modelName: 'ApprovalDecision' },
      select: { organizationId: true, investorId: true },
    });
    facts.rawInvariants = {
      requester: await attempt(() =>
        prisma.approvalDecision.create({
          data: {
            approvalId: created.fund,
            userId: pat.id,
            verdict: 'APPROVE',
            reason: '',
            source: 'PERSON',
          },
        })
      ),
      duplicate: await attempt(async () => {
        await prisma.approvalDecision.create({
          data: {
            approvalId: created.fund,
            userId: cora.id,
            verdict: 'APPROVE',
            reason: '',
            source: 'PERSON',
          },
        });
        await prisma.approvalDecision.create({
          data: {
            approvalId: created.fund,
            userId: cora.id,
            verdict: 'REFUSE',
            reason: 'again',
            source: 'PERSON',
          },
        });
      }),
      expired: await attempt(async () => {
        await prisma.approval.update({
          where: { id: created.organisation },
          data: { state: 'EXPIRED' },
        });
        await prisma.approvalDecision.create({
          data: {
            approvalId: created.organisation,
            userId: owen.id,
            verdict: 'APPROVE',
            reason: '',
            source: 'PERSON',
          },
        });
      }),
      rewrite: await attempt(async () => {
        const row = await prisma.approvalDecision.findFirstOrThrow({
          where: { approvalId: created.fund },
        });
        await prisma.approvalDecision.update({
          where: { id: row.id },
          data: { verdict: 'REFUSE' },
        });
      }),
      secondDeadline: await attempt(async () => {
        // The deadline decides only once it has passed.
        await prisma.approval.update({
          where: { id: created.officeOpen },
          data: { deadlineAt: new Date(now - DAY_MS) },
        });
        await prisma.approvalDecision.create({
          data: {
            approvalId: created.officeOpen,
            verdict: 'REFUSE',
            reason: '',
            source: 'DEADLINE',
          },
        });
        await prisma.approvalDecision.create({
          data: {
            approvalId: created.officeOpen,
            verdict: 'APPROVE',
            reason: '',
            source: 'DEADLINE',
          },
        });
      }),
    };
    // Decision permanence and decided terms, against the raw client. The new
    // rows sit in an organisation nobody belongs to, so no read below sees them.
    const scratchOrg = await prisma.organization.create({
      data: { name: `Scratch ${tag}`, slug: `w3-scratch-${tag}`, kind: 'MANAGER' },
    });
    orgIds.push(scratchOrg.id);
    const rawApproval = async (extra: Record<string, unknown>): Promise<string> =>
      (
        await prisma.approval.create({
          data: {
            organizationId: scratchOrg.id,
            workspace: 'FUND',
            kind: 'raw',
            objectType: 'Fund',
            objectId: `raw-${randomUUID()}`,
            requesterId: pat.id,
            reason: 'raw',
            consequence: 'raw',
            need: [],
            ...extra,
          },
        })
      ).id;
    const lapsed = await rawApproval({ deadlineAt: new Date(now - DAY_MS) });
    const open = await rawApproval({ deadlineAt: new Date(now + DAY_MS) });
    const untouched = await rawApproval({});
    const doomed = await rawApproval({});
    const coraDecision = await prisma.approvalDecision.findFirstOrThrow({
      where: { approvalId: created.fund, userId: cora.id },
    });
    facts.permanence = {
      deleteDecision: await attempt(() =>
        prisma.approvalDecision.delete({ where: { id: coraDecision.id } })
      ),
      decidedAmount: await attempt(() =>
        prisma.approval.update({
          where: { id: created.strategy },
          data: { amount: '10000000' },
        })
      ),
      decidedWorkspace: await attempt(() =>
        prisma.approval.update({
          where: { id: created.strategy },
          data: { workspace: 'ORGANISATION' },
        })
      ),
      decidedTouch: await attempt(() =>
        prisma.approval.update({
          where: { id: created.strategy },
          data: { updatedAt: new Date() },
        })
      ),
      termsAfterDecision: await attempt(() =>
        prisma.approval.update({
          where: { id: created.fund },
          data: { reason: 'changed after cora decided' },
        })
      ),
      assigneesAfterDecision: await attempt(() =>
        prisma.approval.update({
          where: { id: created.fund },
          data: { assignedToIds: [owen.id] },
        })
      ),
      termsBeforeDecision: await attempt(() =>
        prisma.approval.update({
          where: { id: untouched },
          data: { reason: 'edited while undecided' },
        })
      ),
      personPastDeadline: await attempt(() =>
        prisma.approvalDecision.create({
          data: { approvalId: lapsed, userId: owen.id, verdict: 'APPROVE', reason: '', source: 'PERSON' },
        })
      ),
      deadlinePastDeadline: await attempt(() =>
        prisma.approvalDecision.create({
          data: { approvalId: lapsed, verdict: 'REFUSE', reason: '', source: 'DEADLINE' },
        })
      ),
      personBeforeDeadline: await attempt(() =>
        prisma.approvalDecision.create({
          data: { approvalId: open, userId: owen.id, verdict: 'APPROVE', reason: '', source: 'PERSON' },
        })
      ),
      deadlineBeforeDeadline: await attempt(() =>
        prisma.approvalDecision.create({
          data: { approvalId: open, verdict: 'REFUSE', reason: '', source: 'DEADLINE' },
        })
      ),
      deletePending: await attempt(() =>
        prisma.approval.delete({ where: { id: doomed } })
      ),
      // Last: on a database without the guard it removes the row the checks above read.
      deleteDecided: await attempt(() =>
        prisma.approval.delete({ where: { id: created.strategy } })
      ),
    };
    // The organisation's removal takes its decided approvals and their
    // decisions with it (the cascade the triggers let through).
    const scratchApproval = (
      await prisma.approval.create({
        data: {
          organizationId: scratchOrg.id,
          workspace: 'FUND',
          kind: 'raw',
          objectType: 'Fund',
          objectId: 'scratch',
          requesterId: pat.id,
          reason: 'raw',
          consequence: 'raw',
          need: [],
        },
      })
    ).id;
    await prisma.approvalDecision.create({
      data: { approvalId: scratchApproval, userId: owen.id, verdict: 'APPROVE', reason: '', source: 'PERSON' },
    });
    await prisma.approval.update({ where: { id: scratchApproval }, data: { state: 'APPROVED' } });
    facts.organisationCascade = await attempt(() =>
      prisma.organization.delete({ where: { id: scratchOrg.id } })
    );
    facts.cascadeLeft = await prisma.approvalDecision.count({ where: { approvalId: scratchApproval } });
    // `null` when the decided approval did not survive the raw writes above.
    facts.storedAmount =
      (
        await prisma.approval.findUnique({
          where: { id: created.strategy },
          select: { amount: true },
        })
      )?.amount?.toString() ?? null;

    const APPROVALS = `query {
      approvals(orderBy: [{ objectId: asc }]) { id workspace }
      approvalDecisions { id approvalId }
    }`;
    for (const who of [
      'owen',
      'pat',
      'cora',
      'ova',
      'exa',
      'lea',
      'asa',
      'mallory',
    ] as const) {
      steps[`approvals.${who}`] = await run(schema, prisma, P[who], APPROVALS);
    }
    steps['approvals.anonymous'] = await run(schema, prisma, null, APPROVALS);

    // --- Item 5: a fund's dealing state ---------------------------------------
    const DEALING = `query ($fund: String!) {
      fundDealingState(where: { fundId: $fund }) { fundId state reason }
      holderFreezes(where: { fundId: { equals: $fund } }) { id investorId releasedAt }
    }`;
    steps['dealing.before.owen'] = await run(schema, prisma, P.owen, DEALING, {
      fund: fund.id,
    });
    steps['dealing.userWrite'] = await run(
      schema,
      prisma,
      P.owen,
      `mutation ($fund: String!, $by: String!) { createOneFundDealingState(data: { fund: { connect: { id: $fund } }, state: HALTED, byUserId: $by, at: "2026-11-28T00:00:00.000Z", reason: "halt" }) { fundId } }`,
      { fund: fund.id, by: owen.id }
    );
    steps['dealing.serviceWrite'] = await run(
      schema,
      prisma,
      SERVICE,
      `mutation ($fund: String!, $by: String!, $inv: String!) {
        createOneFundDealingState(data: { fund: { connect: { id: $fund } }, state: HALTED, byUserId: $by, at: "2026-11-28T00:00:00.000Z", reason: "halt" }) { fundId state }
        createOneHolderFreeze(data: { fund: { connect: { id: $fund } }, investor: { connect: { id: $inv } }, byUserId: $by, at: "2026-11-28T00:00:00.000Z", reason: "freeze" }) { id }
      }`,
      { fund: fund.id, by: owen.id, inv: inv1.id }
    );
    facts.secondActiveFreeze = await attempt(() =>
      prisma.holderFreeze.create({
        data: {
          fundId: fund.id,
          investorId: inv1.id,
          byUserId: owen.id,
          at: new Date(),
          reason: 'again',
        },
      })
    );
    for (const who of ['owen', 'pat', 'asa', 'lea', 'mallory'] as const) {
      steps[`dealing.${who}`] = await run(schema, prisma, P[who], DEALING, {
        fund: fund.id,
      });
    }
    steps['dealing.anonymous'] = await run(schema, prisma, null, DEALING, {
      fund: fund.id,
    });
    steps['dealing.other.owen'] = await run(schema, prisma, P.owen, DEALING, {
      fund: other.id,
    });

    // --- Cost of the scoped recount and the audit tenancy reads -------------
    // A client that counts the statements it sends.
    const counted = new PrismaClient({
      datasourceUrl: url,
      log: [{ emit: 'event', level: 'query' }],
    });
    let statements = 0;
    counted.$on('query', () => {
      statements += 1;
    });
    const benchOrg = await prisma.organization.create({
      data: { name: `Bench ${tag}`, slug: `w3-bench-${tag}`, kind: 'MANAGER' },
    });
    orgIds.push(benchOrg.id);
    const BENCH_FUNDS = 60;
    const benchFundIds = Array.from({ length: BENCH_FUNDS }, () => randomUUID());
    await prisma.fund.createMany({
      data: benchFundIds.map((id, i) => ({
        id,
        name: `Bench ${i} ${tag}`,
        slug: `w3-bench-${i}-${tag}`,
        organizationId: benchOrg.id,
      })),
    });
    await prisma.holding.createMany({
      data: benchFundIds.flatMap((fundId, i) => [
        { investorId: legacy.id, fundId },
        ...(i % 2 === 0 ? [{ investorId: inv2.id, fundId }] : []),
      ]),
    });
    const BENCH_COUNT = `query ($org: String!) { funds(where: { organizationId: { equals: $org } }) { id _count { holdings } } }`;
    const timings: number[] = [];
    let listStatements = 0;
    let benchCounts: number[] = [];
    const BENCH_RUNS = 5;
    for (let r = 0; r < BENCH_RUNS; r += 1) {
      statements = 0;
      const started = process.hrtime.bigint();
      const result = await run(schema, counted, P.lea, BENCH_COUNT, { org: benchOrg.id });
      timings.push(Number(process.hrtime.bigint() - started) / 1e6);
      listStatements = statements;
      const listed = ((result.data as { funds?: Array<{ _count?: { holdings?: unknown } | null }> } | null)?.funds ?? []);
      benchCounts = listed.map((f) => (typeof f._count?.holdings === 'number' ? f._count.holdings : -1));
    }
    const writeMs: number[] = [];
    const tenancyMs: number[] = [];
    const tenancyStatements: number[] = [];
    const WRITE_RUNS = 40;
    for (let r = 0; r < WRITE_RUNS; r += 1) {
      const a = process.hrtime.bigint();
      await counted.holding.update({ where: { id: hLegacy.id }, data: { currency: r % 2 ? 'USD' : 'EUR' } });
      writeMs.push(Number(process.hrtime.bigint() - a) / 1e6);
    }
    // Counted apart from the writes, whose statement events can land late.
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
    for (let r = 0; r < WRITE_RUNS; r += 1) {
      statements = 0;
      const b = process.hrtime.bigint();
      await resolveAuditTenancy(counted, { modelName: 'Holding', recordId: hLegacy.id, deleted: false, result: null });
      tenancyMs.push(Number(process.hrtime.bigint() - b) / 1e6);
      tenancyStatements.push(statements);
    }
    const pct = (values: number[], q: number): number => {
      const sorted = [...values].sort((x, y) => x - y);
      return Number(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(2));
    };
    facts.bench = {
      funds: BENCH_FUNDS,
      listStatements,
      listMsP50: pct(timings, 0.5),
      counts: benchCounts,
      writeMsP50: pct(writeMs, 0.5),
      writeMsP95: pct(writeMs, 0.95),
      tenancyMsP50: pct(tenancyMs, 0.5),
      tenancyMsP95: pct(tenancyMs, 0.95),
      tenancyStatementsMax: Math.max(...tenancyStatements),
      tenancyStatementsTotal: tenancyStatements.reduce((sum, n) => sum + n, 0),
      writeRuns: WRITE_RUNS,
    };
    await counted.$disconnect();
  } finally {
    await apollo.stop();
    await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.auditLog.deleteMany({
      where: { organizationId: { in: orgIds } },
    });
    // Approvals and their decisions go with their organisation (the cascade
    // below): a decided one cannot be removed on its own.
    await prisma.holderFreeze.deleteMany({
      where: { fund: { organizationId: { in: orgIds } } },
    });
    await prisma.fundDealingState.deleteMany({
      where: { fund: { organizationId: { in: orgIds } } },
    });
    await prisma.roleAssignment.deleteMany({
      where: { organizationId: { in: orgIds } },
    });
    await prisma.fundAssignment.deleteMany({
      where: { fund: { organizationId: { in: orgIds } } },
    });
    await prisma.holding.deleteMany({
      where: { fund: { organizationId: { in: orgIds } } },
    });
    await prisma.fund.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.orgMembership.deleteMany({
      where: { organizationId: { in: orgIds } },
    });
    await prisma.investor.deleteMany({
      where: { organizationId: { in: orgIds } },
    });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }

  process.stdout.write(
    `<<<RESULTS>>>${JSON.stringify({ steps, facts })}<<<END>>>\n`
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`harness failed: ${String(error)}\n`);
  process.exit(1);
});
