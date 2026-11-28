/**
 * Who reads which approval (GAP-MO-DEC-01, AG-17, W-10): the approvals of an
 * organisation, in the workspaces the reader holds there.
 *
 * An approval belongs to one organisation and one workspace. A reader sees it
 * only when they hold that workspace in that organisation:
 *
 * - **A manager organisation** (`Organization.kind = MANAGER`). The workspace
 *   comes from the membership role, as the Manager OS capability matrix gives
 *   it: an owner or admin opens Strategy, Fund and Organisation; a portfolio
 *   manager opens Strategy; a compliance or KYC/AML officer opens Fund. An
 *   in-force workspace role (`RoleAssignment`) adds its own workspace
 *   (STRATEGY → Strategy, FUND → Fund, SHARED → Organisation), except a
 *   verifier, who reads the Record and decides nothing. An auditor or a plain
 *   member opens none.
 * - **An allocator office** (`kind = ALLOCATOR_OFFICE`). Its approvals are in
 *   the ALLOCATOR workspace and are read by the office's decision-making
 *   members (owner, admin, principal, investment lead, operations lead), and
 *   an approval naming an entity only within the member's entity scope, as
 *   every office read is (`./allocator-access.ts`). An auditor or a plain
 *   member reads none.
 *
 * Every rule fails closed: a role or kind not listed opens nothing, and a
 * reader with no membership or role reads no approval.
 *
 * Pure apart from {@link resolveApprovalScope}, which reads the rows the
 * decision needs; `now` is passed in.
 *
 * @module auth/approval-scope
 */

import {
  activeRoleAssignmentWhere,
  resolveEntityScope,
  type EntityScope,
} from './allocator-access';

/** An approval's workspace, as the schema's `ApprovalWorkspace` enum names it. */
export type ApprovalWorkspaceName =
  | 'STRATEGY'
  | 'FUND'
  | 'ORGANISATION'
  | 'ALLOCATOR';

/** The manager workspaces each membership role opens. A role not listed opens none. */
export const MANAGER_ROLE_WORKSPACES: Readonly<
  Record<string, readonly ApprovalWorkspaceName[]>
> = {
  OWNER: ['STRATEGY', 'FUND', 'ORGANISATION'],
  ADMIN: ['STRATEGY', 'FUND', 'ORGANISATION'],
  PORTFOLIO_MANAGER: ['STRATEGY'],
  COMPLIANCE_OFFICER: ['FUND'],
  KYC_AML_OFFICER: ['FUND'],
};

/** The allocator-office membership roles that read the office's approvals. */
export const OFFICE_APPROVAL_ROLES: ReadonlySet<string> = new Set([
  'OWNER',
  'ADMIN',
  'ALLOCATOR_PRINCIPAL',
  'INVESTMENT_LEAD',
  'OPERATIONS_LEAD',
]);

/** The approval workspace each workspace-role workspace opens. */
const ROLE_ASSIGNMENT_WORKSPACE: Readonly<
  Record<string, ApprovalWorkspaceName>
> = {
  STRATEGY: 'STRATEGY',
  FUND: 'FUND',
  SHARED: 'ORGANISATION',
};

/** Workspace roles that open no approval (the verifier reads the Record only). */
const NON_DECIDING_WORKSPACE_ROLES: ReadonlySet<string> = new Set(['VERIFIER']);

/** One organisation's approvals a reader may see. */
export type ApprovalGrant =
  | {
      readonly kind: 'manager';
      readonly organizationId: string;
      readonly workspaces: readonly ApprovalWorkspaceName[];
    }
  | {
      readonly kind: 'office';
      readonly organizationId: string;
      readonly entities: EntityScope;
    };

/** Every organisation's approvals a reader may see. */
export interface ApprovalReadScope {
  readonly grants: readonly ApprovalGrant[];
}

/** The scope that sees no approval. */
export const NO_APPROVAL_SCOPE: ApprovalReadScope = { grants: [] };

/** A membership as the scope reads it. */
export interface ApprovalMembershipRow {
  readonly organizationId: string;
  readonly role: string;
  readonly entityScopeAll: boolean | null;
  readonly entityScopeIds: readonly string[] | null;
  readonly organization: { readonly kind: string } | null;
}

/** An in-force role assignment as the scope reads it. */
export interface ApprovalRoleRow {
  readonly organizationId: string;
  readonly role: string;
  readonly workspace: string;
}

/**
 * The approvals a reader may see, from their memberships and in-force role
 * assignments.
 *
 * @param memberships - The reader's memberships, with each organisation's kind.
 * @param roles - The reader's role assignments in force now.
 * @returns The read scope.
 */
export function approvalScopeOf(
  memberships: readonly ApprovalMembershipRow[],
  roles: readonly ApprovalRoleRow[]
): ApprovalReadScope {
  const manager = new Map<string, Set<ApprovalWorkspaceName>>();
  const offices: ApprovalGrant[] = [];
  const add = (
    organizationId: string,
    workspace: ApprovalWorkspaceName
  ): void => {
    const set = manager.get(organizationId) ?? new Set<ApprovalWorkspaceName>();
    set.add(workspace);
    manager.set(organizationId, set);
  };
  const officeIds = new Set<string>();
  for (const membership of memberships) {
    const kind = membership.organization?.kind;
    if (kind === 'MANAGER') {
      for (const workspace of MANAGER_ROLE_WORKSPACES[membership.role] ?? [])
        add(membership.organizationId, workspace);
    } else if (
      kind === 'ALLOCATOR_OFFICE' &&
      OFFICE_APPROVAL_ROLES.has(membership.role)
    ) {
      officeIds.add(membership.organizationId);
      offices.push({
        kind: 'office',
        organizationId: membership.organizationId,
        entities: resolveEntityScope(membership),
      });
    }
  }
  for (const role of roles) {
    if (
      NON_DECIDING_WORKSPACE_ROLES.has(role.role) ||
      officeIds.has(role.organizationId)
    )
      continue;
    const workspace = ROLE_ASSIGNMENT_WORKSPACE[role.workspace];
    if (workspace) add(role.organizationId, workspace);
  }
  const managerGrants: ApprovalGrant[] = [...manager.entries()]
    .filter(([, workspaces]) => workspaces.size > 0)
    .map(([organizationId, workspaces]) => ({
      kind: 'manager',
      organizationId,
      workspaces: [...workspaces].sort(),
    }));
  return { grants: [...managerGrants, ...offices] };
}

/** A Prisma `where` fragment. */
type WhereFragment = Record<string, unknown>;

/** Matches no row. */
const NOTHING: WhereFragment = { id: { in: [] } };

/**
 * The `Approval` filter for a read scope: an approval of a granted
 * organisation, in a workspace granted there; an office's only in the
 * ALLOCATOR workspace and, when it names an entity, within the entity scope.
 *
 * @param scope - The reader's approval scope.
 * @returns The Prisma `where` fragment.
 */
export function approvalReadWhere(scope: ApprovalReadScope): WhereFragment {
  const branches = scope.grants.map((grant): WhereFragment => {
    if (grant.kind === 'manager') {
      return {
        organizationId: { equals: grant.organizationId },
        workspace: {
          in: grant.workspaces.filter((workspace) => workspace !== 'ALLOCATOR'),
        },
      };
    }
    const office: WhereFragment = {
      organizationId: { equals: grant.organizationId },
      workspace: { equals: 'ALLOCATOR' },
    };
    if (grant.entities.all) return office;
    return {
      ...office,
      OR: [
        { investorId: { equals: null } },
        { investorId: { in: [...grant.entities.investorIds] } },
      ],
    };
  });
  return branches.length === 0 ? NOTHING : { OR: branches };
}

/** The narrow Prisma surface {@link resolveApprovalScope} reads. */
export interface ApprovalScopePrismaClient {
  orgMembership: {
    findMany(args: {
      where: { userId: string };
      select: {
        organizationId: true;
        role: true;
        entityScopeAll: true;
        entityScopeIds: true;
        organization: { select: { kind: true } };
      };
    }): Promise<ApprovalMembershipRow[]>;
  };
  roleAssignment: {
    findMany(args: {
      where: Record<string, unknown>;
      select: { organizationId: true; role: true; workspace: true };
    }): Promise<ApprovalRoleRow[]>;
  };
}

/**
 * Read a user's approval scope.
 *
 * @param prisma - The Prisma client (or a structural subset).
 * @param userId - The reader.
 * @param now - The instant role assignments are judged at.
 * @returns The scope.
 */
export async function resolveApprovalScope(
  prisma: ApprovalScopePrismaClient,
  userId: string,
  now: Date
): Promise<ApprovalReadScope> {
  const [memberships, roles] = await Promise.all([
    prisma.orgMembership.findMany({
      where: { userId },
      select: {
        organizationId: true,
        role: true,
        entityScopeAll: true,
        entityScopeIds: true,
        organization: { select: { kind: true } },
      },
    }),
    prisma.roleAssignment.findMany({
      where: { userId, ...activeRoleAssignmentWhere(now) },
      select: { organizationId: true, role: true, workspace: true },
    }),
  ]);
  return approvalScopeOf(memberships, roles);
}
