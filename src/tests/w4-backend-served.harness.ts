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

  await prisma.$disconnect();
  process.stdout.write(
    `<<<RESULTS>>>${JSON.stringify({ steps, facts })}<<<END>>>\n`
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`harness failed: ${String(error)}\n`);
  process.exit(1);
});
