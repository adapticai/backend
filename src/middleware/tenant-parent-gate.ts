/**
 * What a reader may follow from an `Organization` or `Fund` row they are not
 * a member of.
 *
 * The tenancy middleware scopes the ROOT reads of these models by the
 * reader's memberships (`buildScopeWhere`), widened for an organisation and
 * its funds by an in-force workspace role (GAP-MO-ROLE-03: "that
 * Organization row and its funds list, read-only"). A row can also reach a
 * reader by another path: a fund a user is only assigned to names its
 * organisation (`Fund.organization`), an investor no office owns names the
 * organisation whose register it is on (`Investor.organization`), a holding
 * names its fund. The row's relations were then served whole: its members
 * and their roles, its investors, every fund's assignments and holdings.
 *
 * The rule here is default-deny by parent. From an `Organization` or `Fund`
 * row outside the reader's MEMBERSHIP entitlement (their organisations, and
 * the funds of those organisations or assigned to them; never the role-held
 * widening), the reader gets the row's own columns and only:
 *
 * - `Organization.funds`, held to `Fund`'s own root read scope (so a role
 *   holder reads the organisation's funds list, and a fund's assignee reads
 *   only the funds they could read at the root);
 * - `Fund.organization`, the one non-null to-one: the fund's organisation row
 *   (its own columns; its relations are held by this same rule).
 *
 * Every other relation and the `_count` of such a row is withheld: an empty
 * list, `null` for a nullable field. Rows inside the membership entitlement
 * are untouched.
 *
 * @module middleware/tenant-parent-gate
 */

import type { Entitlement } from '../auth/tenancy-scope';

/** The parent types this gate holds. */
export const TENANT_PARENT_TYPES: ReadonlySet<string> = new Set([
  'Organization',
  'Fund',
]);

/** What the middleware does with a field below a tenant parent row. */
export type TenantParentGate =
  /** Serve the field as the rest of the middleware would. */
  | { readonly kind: 'pass' }
  /** Serve the field with `Fund`'s root read scope ANDed onto its `where`. */
  | { readonly kind: 'scopeFunds' }
  /** Withhold the field (an empty list, or `null`). */
  | { readonly kind: 'withhold' };

const PASS: TenantParentGate = { kind: 'pass' };
const WITHHOLD: TenantParentGate = { kind: 'withhold' };
const SCOPE_FUNDS: TenantParentGate = { kind: 'scopeFunds' };

/** The fields followed from a non-member's row, by parent type. */
const FOLLOWED: Readonly<
  Record<string, Readonly<Record<string, TenantParentGate>>>
> = {
  Organization: { funds: SCOPE_FUNDS },
  Fund: { organization: PASS },
};

function stringField(row: unknown, field: string): string | null {
  if (row === null || typeof row !== 'object') return null;
  const value = (row as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : null;
}

/**
 * Whether a tenant parent row lies inside the reader's membership
 * entitlement. A row whose key columns are absent is outside (fail closed).
 *
 * @param parentType - `Organization` or `Fund`.
 * @param row - The parent row, as the root resolver returned it.
 * @param ent - The reader's membership entitlement, or `null` for no identity.
 */
export function insideMembership(
  parentType: string,
  row: unknown,
  ent: Entitlement | null
): boolean {
  if (ent === null) return false;
  const id = stringField(row, 'id');
  if (id === null) return false;
  if (parentType === 'Organization') return ent.orgIds.includes(id);
  if (parentType === 'Fund') {
    if (ent.fundIds.includes(id)) return true;
    const organizationId = stringField(row, 'organizationId');
    return organizationId !== null && ent.orgIds.includes(organizationId);
  }
  return true;
}

/**
 * The gate for one relation (or `_count`) field below a tenant parent row.
 * Call it only for fields that return an object type; a row's own columns
 * are always served.
 *
 * @param parentType - The GraphQL parent type name.
 * @param fieldName - The field being resolved.
 * @param row - The parent row.
 * @param ent - The reader's membership entitlement, or `null` for no identity.
 * @returns What to do with the field.
 */
export function tenantParentGate(
  parentType: string,
  fieldName: string,
  row: unknown,
  ent: Entitlement | null
): TenantParentGate {
  if (!TENANT_PARENT_TYPES.has(parentType)) return PASS;
  if (insideMembership(parentType, row, ent)) return PASS;
  return FOLLOWED[parentType]?.[fieldName] ?? WITHHOLD;
}
