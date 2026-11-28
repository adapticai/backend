/**
 * Who reads which approval, and who reads a fund's dealing state, the pure
 * halves (GAP-MO-DEC-01, AG-17, W-10, GAP-MO-FND-03): the workspace each role
 * opens, the `Approval` filter built from it, the generated read roots the
 * tenancy middleware classifies, and the write rule. The served half is
 * `src/tests/w3-backend-scope.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import {
  approvalReadWhere,
  approvalScopeOf,
  NO_APPROVAL_SCOPE,
  resolveApprovalScope,
  type ApprovalMembershipRow,
  type ApprovalScopePrismaClient,
} from '../approval-scope';
import {
  anonymousScopeWhere,
  buildScopeWhere,
  classifyGovernedField,
  isAlwaysEnforced,
  NO_OFFICE_SCOPE,
  type Entitlement,
} from '../tenancy-scope';
import {
  ALWAYS_ENFORCED_MUTATION_MODELS,
  ruleFor,
} from '../mutation-authorization';

const MANAGER = '11111111-1111-1111-1111-111111111111';
const OFFICE = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';
const INV = '44444444-4444-4444-4444-444444444444';

function membership(
  organizationId: string,
  role: string,
  kind: string,
  scope: { all?: boolean; ids?: string[] } = {}
): ApprovalMembershipRow {
  return {
    organizationId,
    role,
    entityScopeAll: scope.all ?? false,
    entityScopeIds: scope.ids ?? [],
    organization: { kind },
  };
}

describe('approvalScopeOf', () => {
  it('opens the manager workspaces each membership role works in, and none for an auditor or a plain member', () => {
    const workspaces = (role: string): unknown =>
      approvalScopeOf([membership(MANAGER, role, 'MANAGER')], []).grants[0] ??
      null;
    expect(workspaces('OWNER')).toEqual({
      kind: 'manager',
      organizationId: MANAGER,
      workspaces: ['FUND', 'ORGANISATION', 'STRATEGY'],
    });
    expect(workspaces('ADMIN')).toEqual({
      kind: 'manager',
      organizationId: MANAGER,
      workspaces: ['FUND', 'ORGANISATION', 'STRATEGY'],
    });
    expect(workspaces('PORTFOLIO_MANAGER')).toEqual({
      kind: 'manager',
      organizationId: MANAGER,
      workspaces: ['STRATEGY'],
    });
    expect(workspaces('COMPLIANCE_OFFICER')).toEqual({
      kind: 'manager',
      organizationId: MANAGER,
      workspaces: ['FUND'],
    });
    expect(workspaces('KYC_AML_OFFICER')).toEqual({
      kind: 'manager',
      organizationId: MANAGER,
      workspaces: ['FUND'],
    });
    expect(workspaces('AUDITOR')).toBeNull();
    expect(workspaces('MEMBER')).toBeNull();
  });

  it('adds the workspace of an in-force workspace role, except a verifier, with or without a membership', () => {
    const scope = approvalScopeOf(
      [membership(MANAGER, 'PORTFOLIO_MANAGER', 'MANAGER')],
      [
        { organizationId: MANAGER, role: 'SECOND_APPROVER', workspace: 'FUND' },
        { organizationId: OTHER, role: 'OVERSIGHT', workspace: 'STRATEGY' },
        { organizationId: OTHER, role: 'VERIFIER', workspace: 'SHARED' },
        { organizationId: OTHER, role: 'COO', workspace: 'SHARED' },
      ]
    );
    expect(scope.grants).toEqual([
      {
        kind: 'manager',
        organizationId: MANAGER,
        workspaces: ['FUND', 'STRATEGY'],
      },
      {
        kind: 'manager',
        organizationId: OTHER,
        workspaces: ['ORGANISATION', 'STRATEGY'],
      },
    ]);
  });

  it("opens an office's ALLOCATOR approvals to its deciding members, within their entity scope, and to nobody else there", () => {
    const listed = approvalScopeOf(
      [
        membership(OFFICE, 'INVESTMENT_LEAD', 'ALLOCATOR_OFFICE', {
          ids: [INV],
        }),
      ],
      []
    );
    expect(listed.grants).toEqual([
      {
        kind: 'office',
        organizationId: OFFICE,
        entities: { all: false, investorIds: [INV] },
      },
    ]);
    expect(
      approvalScopeOf(
        [membership(OFFICE, 'AUDITOR', 'ALLOCATOR_OFFICE', { all: true })],
        []
      ).grants
    ).toEqual([]);
    expect(
      approvalScopeOf(
        [membership(OFFICE, 'MEMBER', 'ALLOCATOR_OFFICE', { all: true })],
        []
      ).grants
    ).toEqual([]);
    // An office's OWNER opens no manager workspace there.
    expect(
      approvalScopeOf(
        [membership(OFFICE, 'OWNER', 'ALLOCATOR_OFFICE', { all: true })],
        []
      ).grants
    ).toEqual([
      { kind: 'office', organizationId: OFFICE, entities: { all: true } },
    ]);
  });

  it('opens nothing for an organisation whose kind is unknown', () => {
    expect(
      approvalScopeOf(
        [
          {
            organizationId: MANAGER,
            role: 'OWNER',
            entityScopeAll: true,
            entityScopeIds: [],
            organization: null,
          },
        ],
        []
      ).grants
    ).toEqual([]);
  });
});

describe('approvalReadWhere', () => {
  it('matches nothing for a reader with no grant', () => {
    expect(approvalReadWhere(NO_APPROVAL_SCOPE)).toEqual({ id: { in: [] } });
  });

  it("names each organisation with its workspaces, and an office's entity scope", () => {
    expect(
      approvalReadWhere({
        grants: [
          {
            kind: 'manager',
            organizationId: MANAGER,
            workspaces: ['STRATEGY'],
          },
          {
            kind: 'office',
            organizationId: OFFICE,
            entities: { all: false, investorIds: [INV] },
          },
          { kind: 'office', organizationId: OTHER, entities: { all: true } },
        ],
      })
    ).toEqual({
      OR: [
        {
          organizationId: { equals: MANAGER },
          workspace: { in: ['STRATEGY'] },
        },
        {
          organizationId: { equals: OFFICE },
          workspace: { equals: 'ALLOCATOR' },
          OR: [{ investorId: { equals: null } }, { investorId: { in: [INV] } }],
        },
        {
          organizationId: { equals: OTHER },
          workspace: { equals: 'ALLOCATOR' },
        },
      ],
    });
  });
});

describe('resolveApprovalScope', () => {
  it('reads memberships with their organisation kind and only the role assignments in force at now', async () => {
    const now = new Date('2026-11-28T00:00:00Z');
    const calls: unknown[] = [];
    const prisma: ApprovalScopePrismaClient = {
      orgMembership: {
        findMany: async (args) => {
          calls.push(args);
          return [membership(MANAGER, 'COMPLIANCE_OFFICER', 'MANAGER')];
        },
      },
      roleAssignment: {
        findMany: async (args) => {
          calls.push(args);
          return [
            {
              organizationId: MANAGER,
              role: 'OVERSIGHT',
              workspace: 'STRATEGY',
            },
          ];
        },
      },
    };
    const scope = await resolveApprovalScope(prisma, 'u1', now);
    expect(scope.grants).toEqual([
      {
        kind: 'manager',
        organizationId: MANAGER,
        workspaces: ['FUND', 'STRATEGY'],
      },
    ]);
    expect(calls[1]).toEqual({
      where: {
        userId: 'u1',
        startsAt: { lte: now },
        OR: [{ endsAt: { equals: null } }, { endsAt: { gt: now } }],
      },
      select: { organizationId: true, role: true, workspace: true },
    });
  });
});

describe('the approval and dealing models on the tenancy guard', () => {
  const ent: Entitlement = {
    userId: 'u1',
    orgIds: [MANAGER],
    fundIds: ['f-assigned'],
  };

  it('classifies every generated read root of the four models as scoped, in every mode', () => {
    for (const [model, plural] of [
      ['Approval', 'approvals'],
      ['ApprovalDecision', 'approvalDecisions'],
      ['FundDealingState', 'fundDealingStates'],
      ['HolderFreeze', 'holderFreezes'],
    ] as const) {
      for (const field of [
        plural,
        model.charAt(0).toLowerCase() + model.slice(1),
        `get${model}`,
        `findFirst${model}`,
        `aggregate${model}`,
        `groupBy${model}`,
      ]) {
        expect(classifyGovernedField(field), field).toEqual({
          model,
          opKind: 'whereScope',
        });
      }
      expect(isAlwaysEnforced(model)).toBe(true);
      expect(anonymousScopeWhere(model)).toBeNull();
    }
  });

  it("scopes approvals by the reader's approval scope, decisions through their approval, and dealing records by the fund's organisation", () => {
    const approvals = {
      grants: [
        {
          kind: 'manager' as const,
          organizationId: MANAGER,
          workspaces: ['FUND' as const],
        },
      ],
    };
    expect(
      buildScopeWhere('Approval', ent, NO_OFFICE_SCOPE, approvals)
    ).toEqual({
      OR: [
        { organizationId: { equals: MANAGER }, workspace: { in: ['FUND'] } },
      ],
    });
    expect(
      buildScopeWhere('ApprovalDecision', ent, NO_OFFICE_SCOPE, approvals)
    ).toEqual({
      approval: {
        is: {
          OR: [
            {
              organizationId: { equals: MANAGER },
              workspace: { in: ['FUND'] },
            },
          ],
        },
      },
    });
    // Without an approval scope, no approval.
    expect(buildScopeWhere('Approval', ent)).toEqual({ id: { in: [] } });
    // A fund assignment alone is not membership of the fund's organisation.
    expect(buildScopeWhere('FundDealingState', ent)).toEqual({
      fund: { is: { organizationId: { in: [MANAGER] } } },
    });
    expect(buildScopeWhere('HolderFreeze', ent)).toEqual({
      fund: { is: { organizationId: { in: [MANAGER] } } },
    });
  });

  it('holds every generated write of the four models to the service, in every mode', () => {
    for (const model of [
      'Approval',
      'ApprovalDecision',
      'FundDealingState',
      'HolderFreeze',
    ]) {
      expect(ruleFor(model)).toEqual({ policy: 'service_only' });
      expect(ALWAYS_ENFORCED_MUTATION_MODELS.has(model)).toBe(true);
    }
  });
});
