/**
 * The default-deny gate below an `Organization` or `Fund` row the reader is
 * not a member of: the pure rule. The served half (a role holder and a fund
 * assignee following those rows' relations) is `src/tests/w3-backend-scope.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import type { Entitlement } from '../../auth/tenancy-scope';
import { insideMembership, tenantParentGate } from '../tenant-parent-gate';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const FUND = 'fund-1';
const ASSIGNED = 'fund-9';

const member: Entitlement = { userId: 'u', orgIds: [ORG], fundIds: [FUND] };
const assignee: Entitlement = { userId: 'a', orgIds: [], fundIds: [ASSIGNED] };
const nobody: Entitlement = { userId: 'n', orgIds: [], fundIds: [] };

describe('insideMembership', () => {
  it('reads an organisation by its id, a fund by its id or its organisation', () => {
    expect(insideMembership('Organization', { id: ORG }, member)).toBe(true);
    expect(insideMembership('Organization', { id: OTHER_ORG }, member)).toBe(
      false
    );
    expect(
      insideMembership('Fund', { id: FUND, organizationId: OTHER_ORG }, member)
    ).toBe(true);
    expect(
      insideMembership('Fund', { id: 'fund-x', organizationId: ORG }, member)
    ).toBe(true);
    expect(
      insideMembership('Fund', { id: ASSIGNED, organizationId: ORG }, assignee)
    ).toBe(true);
    expect(
      insideMembership(
        'Fund',
        { id: 'fund-x', organizationId: OTHER_ORG },
        member
      )
    ).toBe(false);
  });

  it('holds a row with no key, and a reader with no identity, outside', () => {
    expect(insideMembership('Organization', {}, member)).toBe(false);
    expect(insideMembership('Fund', { organizationId: ORG }, member)).toBe(
      false
    );
    expect(insideMembership('Organization', { id: ORG }, null)).toBe(false);
  });
});

describe('tenantParentGate', () => {
  it("passes every relation of a member's own organisation and fund", () => {
    for (const field of ['members', 'investors', 'funds', '_count']) {
      expect(
        tenantParentGate('Organization', field, { id: ORG }, member)
      ).toEqual({ kind: 'pass' });
    }
    for (const field of ['assignments', 'holdings', 'manager', '_count']) {
      expect(
        tenantParentGate(
          'Fund',
          field,
          { id: FUND, organizationId: ORG },
          member
        )
      ).toEqual({ kind: 'pass' });
    }
  });

  it("follows only an outside organisation's funds, under the fund scope, and withholds everything else", () => {
    expect(
      tenantParentGate('Organization', 'funds', { id: OTHER_ORG }, assignee)
    ).toEqual({ kind: 'scopeFunds' });
    for (const field of [
      'members',
      'investors',
      'investorDocuments',
      'taxDocuments',
      'notificationEvents',
      'mandates',
      '_count',
    ]) {
      expect(
        tenantParentGate('Organization', field, { id: OTHER_ORG }, assignee),
        field
      ).toEqual({ kind: 'withhold' });
    }
  });

  it("follows only an outside fund's organisation, and withholds its people and records", () => {
    const outside = { id: 'fund-x', organizationId: OTHER_ORG };
    expect(tenantParentGate('Fund', 'organization', outside, nobody)).toEqual({
      kind: 'pass',
    });
    for (const field of [
      'assignments',
      'holdings',
      'manager',
      'operator',
      'brokerageAccounts',
      'investorTransactions',
      '_count',
    ]) {
      expect(tenantParentGate('Fund', field, outside, nobody), field).toEqual({
        kind: 'withhold',
      });
    }
  });

  it('withholds below an organisation for a caller with no identity, and leaves every other parent type alone', () => {
    expect(
      tenantParentGate('Organization', 'members', { id: ORG }, null)
    ).toEqual({ kind: 'withhold' });
    expect(tenantParentGate('Holding', 'fund', { id: 'h' }, nobody)).toEqual({
      kind: 'pass',
    });
  });
});
