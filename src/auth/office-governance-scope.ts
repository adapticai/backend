/**
 * Who reads an allocator office's policy and authority (AG-15, AG-16): its
 * policy versions and their allocation ranges, its approval-matrix rules and
 * its absences.
 *
 * They are the office's governing record, so they are read by the people
 * who govern and audit it, and no one else:
 *
 * - a member of the office (`Organization.kind = ALLOCATOR_OFFICE`) in an
 *   allocator role: owner, admin, principal, investment lead, operations
 *   lead ({@link OFFICE_APPROVAL_ROLES}, the same roles that decide its
 *   approvals), or its auditor (`AUDITOR`);
 * - a holder of an auditor grant on the office active now
 *   (`isAuditorGrantActive`), whatever entities it names.
 *
 * A plain member, a member of a manager organisation, a workspace-role holder
 * and a caller with no identity read none. Every rule fails closed: a role or
 * kind not listed opens nothing.
 *
 * @module auth/office-governance-scope
 */

import {
  activeAuditorGrantWhere,
  isAuditorGrantActive,
} from './allocator-access';
import { OFFICE_APPROVAL_ROLES } from './approval-scope';

/** The office membership roles that read the office's policy and authority. */
export const OFFICE_GOVERNANCE_ROLES: ReadonlySet<string> = new Set([
  ...OFFICE_APPROVAL_ROLES,
  'AUDITOR',
]);

/** A membership as the scope reads it. */
export interface GovernanceMembershipRow {
  readonly organizationId: string;
  readonly role: string;
  readonly organization: { readonly kind: string } | null;
}

/** An auditor grant as the scope reads it. */
export interface GovernanceGrantRow {
  readonly officeOrganizationId: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

/**
 * The offices whose policy and authority a reader may see.
 *
 * @param memberships - The reader's memberships, with each organisation's kind.
 * @param grants - The reader's auditor grants.
 * @param now - The instant grants are judged at.
 * @returns The office ids, de-duplicated and sorted.
 */
export function officeGovernanceOfficeIdsOf(
  memberships: readonly GovernanceMembershipRow[],
  grants: readonly GovernanceGrantRow[],
  now: Date
): string[] {
  const ids = new Set<string>();
  for (const membership of memberships) {
    if (
      membership.organization?.kind === 'ALLOCATOR_OFFICE' &&
      OFFICE_GOVERNANCE_ROLES.has(membership.role)
    ) {
      ids.add(membership.organizationId);
    }
  }
  for (const grant of grants) {
    if (isAuditorGrantActive(grant, now)) ids.add(grant.officeOrganizationId);
  }
  return [...ids].sort();
}

/** The narrow Prisma surface {@link resolveOfficeGovernanceOfficeIds} reads. */
export interface OfficeGovernancePrismaClient {
  orgMembership: {
    findMany(args: {
      where: { userId: string };
      select: {
        organizationId: true;
        role: true;
        organization: { select: { kind: true } };
      };
    }): Promise<GovernanceMembershipRow[]>;
  };
  auditorGrant: {
    findMany(args: {
      where: Record<string, unknown>;
      select: { officeOrganizationId: true; expiresAt: true; revokedAt: true };
    }): Promise<GovernanceGrantRow[]>;
  };
}

/**
 * Read the offices whose policy and authority a user may see.
 *
 * @param prisma - The Prisma client (or a structural subset).
 * @param userId - The reader.
 * @param now - The instant grants are judged at.
 * @returns The office ids.
 */
export async function resolveOfficeGovernanceOfficeIds(
  prisma: OfficeGovernancePrismaClient,
  userId: string,
  now: Date
): Promise<string[]> {
  const [memberships, grants] = await Promise.all([
    prisma.orgMembership.findMany({
      where: { userId },
      select: {
        organizationId: true,
        role: true,
        organization: { select: { kind: true } },
      },
    }),
    prisma.auditorGrant.findMany({
      where: {
        AND: [activeAuditorGrantWhere(now), { userId: { equals: userId } }],
      },
      select: { officeOrganizationId: true, expiresAt: true, revokedAt: true },
    }),
  ]);
  return officeGovernanceOfficeIdsOf(memberships, grants, now);
}
