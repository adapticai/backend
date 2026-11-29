/**
 * The approvals settle (W4-BACKEND-APPROVAL-SETTLE) against a real Postgres
 * migrated to the head of `prisma/migrations`, with two concurrent deciders
 * on separate connections.
 *
 * Each case pins one interleaving and names the guard that is its only
 * defence, so removing that guard turns exactly this case red:
 *
 * - `decideApproval` paused between its insert and its settle, a refusal
 *   arriving through a separate writer: only the transaction's row lock holds
 *   the refusal back until the settle commits.
 * - Generated-style writes (each its own transaction) racing an approve
 *   settle against a refusal: only the BEFORE UPDATE trigger
 *   (`approval_refused_exists`) refuses the APPROVED settle.
 * - Two holders of one step: only the partial unique index
 *   (`approval_step_decided`) refuses the second, because `decideApproval`
 *   carries no "step taken" check of its own.
 *
 * "Consistent" is checked one way throughout: the stored state equals the
 * state the stored decisions settle (`settledStateOf`).
 *
 * Needs `W4_IT_DATABASE_URL` (scripts/test-db/global-setup.ts provisions it).
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  decideApproval,
  settledStateOf,
  type DecideApprovalHooks,
  type DecideApprovalInput,
} from '../resolvers/custom/approval-decision-service';
import type { BackendPrincipal } from '../auth/token-verifier';
import { withoutCodeFrame } from '../middleware/decision-invariant-errors';

const DATABASE_URL = process.env.W4_IT_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    'No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.'
  );
}

const SERVICE: BackendPrincipal = { kind: 'server', sub: 'platform:test' };
const USER: BackendPrincipal = { kind: 'user', sub: randomUUID(), roles: [] };
const SUITE_TIMEOUT_MS = 60_000;
const LOCK_POLL_MS = 25;
const LOCK_WAIT_MS = 5_000;

/** The deciders' connections: one client each, so neither waits on the other's pool. */
let a: PrismaClient;
let b: PrismaClient;
let organizationId: string;
const requesterId = randomUUID();

type Outcome = { ok: true; value: unknown } | { ok: false; reason: string };

/** A write's outcome: `ok`, or the invariant name its error carries. */
async function outcome(write: Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: await write };
  } catch (error: unknown) {
    const named = error as {
      reason?: unknown;
      message?: unknown;
      code?: unknown;
    };
    if (typeof named.reason === 'string')
      return { ok: false, reason: named.reason };
    const message = withoutCodeFrame(String(named.message ?? error));
    const invariant = message.match(/approval_[a-z_]+/);
    if (invariant) return { ok: false, reason: invariant[0] };
    if (named.code === 'P2002')
      return { ok: false, reason: 'unique_violation' };
    return { ok: false, reason: message.slice(0, 300) };
  }
}

/**
 * Resolve once `write` is either finished or blocked on a lock (seen in
 * `pg_stat_activity` from a third connection): the point at which the
 * interleaving under test is fixed.
 */
async function blockedOrDone(
  write: Promise<Outcome>
): Promise<'blocked' | 'done'> {
  let done = false;
  void write.then(() => {
    done = true;
  });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    if (done) return 'done';
    const waiting = await a.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (Number(waiting[0]?.n ?? 0) > 0) return 'blocked';
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error('the concurrent writer neither finished nor blocked');
}

async function newApproval(steps: number): Promise<string> {
  const approval = await a.approval.create({
    data: {
      organizationId,
      workspace: 'FUND',
      kind: 'test.settle',
      objectType: 'Fund',
      objectId: randomUUID(),
      requesterId,
      reason: 'settle race',
      consequence: 'none',
      need: Array.from({ length: steps }, (_, i) => ({ roles: [`role_${i}`] })),
    },
  });
  return approval.id;
}

function decide(
  client: PrismaClient,
  approvalId: string,
  verdict: 'APPROVE' | 'REFUSE',
  step: number | null,
  hooks?: DecideApprovalHooks,
  deciderId: string = randomUUID()
): Promise<Outcome> {
  const input: DecideApprovalInput = {
    approvalId,
    deciderId,
    verdict,
    reason: `${verdict} ${step}`,
    step,
  };
  return outcome(decideApproval(client, SERVICE, input, hooks));
}

/** A generated-style decision insert: its own transaction, as `createOneApprovalDecision` runs. */
function rawDecision(
  client: Pick<PrismaClient, 'approvalDecision'>,
  approvalId: string,
  verdict: 'APPROVE' | 'REFUSE',
  step: number | null,
  source: 'PERSON' | 'DEADLINE' = 'PERSON'
): Promise<Outcome> {
  return outcome(
    client.approvalDecision.create({
      data: {
        approvalId,
        userId: source === 'PERSON' ? randomUUID() : null,
        verdict,
        reason: '',
        source,
        step,
      },
    })
  );
}

/** A generated-style settle: its own transaction, as `updateOneApproval` runs. */
function rawSettle(
  client: PrismaClient,
  approvalId: string,
  state: 'APPROVED' | 'REFUSED'
): Promise<Outcome> {
  return outcome(
    client.approval.update({
      where: { id: approvalId },
      data: { state, decidedAt: new Date() },
    })
  );
}

interface Stored {
  state: string;
  decisions: Array<{
    verdict: 'APPROVE' | 'REFUSE';
    source: 'PERSON' | 'DEADLINE';
    step: number | null;
  }>;
  needLength: number;
}

async function stored(approvalId: string): Promise<Stored> {
  const row = await a.approval.findUniqueOrThrow({
    where: { id: approvalId },
    select: {
      state: true,
      need: true,
      decisions: {
        select: { verdict: true, source: true, step: true },
        orderBy: { at: 'asc' },
      },
    },
  });
  return {
    state: row.state,
    decisions: row.decisions,
    needLength: Array.isArray(row.need) ? row.need.length : 0,
  };
}

function expectConsistent(row: Stored): void {
  expect(row.state, JSON.stringify(row)).toBe(
    settledStateOf(row.needLength, row.decisions)
  );
}

beforeAll(async () => {
  a = new PrismaClient({ datasourceUrl: DATABASE_URL });
  b = new PrismaClient({ datasourceUrl: DATABASE_URL });
  const org = await a.organization.create({
    data: {
      name: 'Settle race',
      slug: `settle-race-${randomUUID().slice(0, 8)}`,
    },
  });
  organizationId = org.id;
}, SUITE_TIMEOUT_MS);

afterAll(async () => {
  await a.$disconnect();
  await b.$disconnect();
});

describe('decideApproval: two concurrent deciders through decideApproval', () => {
  it(
    'approve first, refuse waiting on the lock: APPROVED with the approve alone, the refusal refused approval_not_pending',
    async () => {
      const id = await newApproval(1);
      let refusal: Promise<Outcome> | null = null;
      const approve = await decide(a, id, 'APPROVE', 0, {
        beforeSettle: async () => {
          refusal = decide(b, id, 'REFUSE', null);
          expect(await blockedOrDone(refusal)).toBe('blocked');
        },
      });
      expect(approve).toMatchObject({
        ok: true,
        value: { settled: true, approval: { state: 'APPROVED' } },
      });
      expect(await refusal).toEqual({
        ok: false,
        reason: 'approval_not_pending',
      });
      const row = await stored(id);
      expect(row.state).toBe('APPROVED');
      expect(row.decisions.map((d) => d.verdict)).toEqual(['APPROVE']);
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'refuse first, approve waiting on the lock: REFUSED with the refusal alone, the approve refused approval_not_pending',
    async () => {
      const id = await newApproval(1);
      let approval: Promise<Outcome> | null = null;
      const refuse = await decide(a, id, 'REFUSE', null, {
        beforeSettle: async () => {
          approval = decide(b, id, 'APPROVE', 0);
          expect(await blockedOrDone(approval)).toBe('blocked');
        },
      });
      expect(refuse).toMatchObject({
        ok: true,
        value: { settled: true, approval: { state: 'REFUSED' } },
      });
      expect(await approval).toEqual({
        ok: false,
        reason: 'approval_not_pending',
      });
      const row = await stored(id);
      expect(row.state).toBe('REFUSED');
      expect(row.decisions.map((d) => d.verdict)).toEqual(['REFUSE']);
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'the in-flight interleaving: a generated refusal arriving between the insert and the settle waits for the settle, then is refused (the transaction is its only guard)',
    async () => {
      const id = await newApproval(1);
      let refusal: Promise<Outcome> | null = null;
      const approve = await decide(a, id, 'APPROVE', 0, {
        beforeSettle: async () => {
          refusal = rawDecision(b, id, 'REFUSE', null);
          await blockedOrDone(refusal);
        },
      });
      expect(await refusal).toEqual({
        ok: false,
        reason: 'approval_not_pending',
      });
      expect(approve).toMatchObject({
        ok: true,
        value: { settled: true, approval: { state: 'APPROVED' } },
      });
      const row = await stored(id);
      expect(row.state).toBe('APPROVED');
      expect(row.decisions.map((d) => d.verdict)).toEqual(['APPROVE']);
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );
});

describe('generated writes, each its own transaction (the trigger is their only guard)', () => {
  it(
    'approve and refuse inserted, then both settles: the APPROVED settle is refused approval_refused_exists and the approval ends REFUSED',
    async () => {
      const id = await newApproval(1);
      expect(await rawDecision(a, id, 'APPROVE', 0)).toMatchObject({
        ok: true,
      });
      expect(await rawDecision(b, id, 'REFUSE', null)).toMatchObject({
        ok: true,
      });
      expect(await rawSettle(a, id, 'APPROVED')).toEqual({
        ok: false,
        reason: 'approval_refused_exists',
      });
      expect(await rawSettle(b, id, 'REFUSED')).toMatchObject({ ok: true });
      const row = await stored(id);
      expect(row.state).toBe('REFUSED');
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    "PLAN.md's in-flight interleaving: a refusal's insert held open while the approve settles; the settle waits on the row lock, then is refused, and the refusal settles REFUSED",
    async () => {
      const id = await newApproval(1);
      expect(await rawDecision(a, id, 'APPROVE', 0)).toMatchObject({
        ok: true,
      });
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let inserted: () => void = () => undefined;
      const insertDone = new Promise<void>((resolve) => {
        inserted = resolve;
      });
      const refusal = outcome(
        b.$transaction(
          async (tx) => {
            await tx.approvalDecision.create({
              data: {
                approvalId: id,
                userId: randomUUID(),
                verdict: 'REFUSE',
                reason: '',
                source: 'PERSON',
                step: null,
              },
            });
            inserted();
            await held;
          },
          { timeout: SUITE_TIMEOUT_MS }
        )
      );
      await insertDone;
      const settle = rawSettle(a, id, 'APPROVED');
      expect(await blockedOrDone(settle)).toBe('blocked');
      release();
      expect(await refusal).toMatchObject({ ok: true });
      expect(await settle).toEqual({
        ok: false,
        reason: 'approval_refused_exists',
      });
      expect(await rawSettle(b, id, 'REFUSED')).toMatchObject({ ok: true });
      const row = await stored(id);
      expect(row.state).toBe('REFUSED');
      expect(row.decisions.map((d) => d.verdict)).toEqual([
        'APPROVE',
        'REFUSE',
      ]);
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );
});

describe('steps (the partial unique index and the range check)', () => {
  it(
    'two holders of one step through decideApproval: the second is refused approval_step_decided, and the request settles only when the last step is approved',
    async () => {
      const id = await newApproval(2);
      expect(await decide(a, id, 'APPROVE', 0)).toMatchObject({
        ok: true,
        value: { settled: false, approval: { state: 'PENDING' } },
      });
      expect(await decide(b, id, 'APPROVE', 0)).toEqual({
        ok: false,
        reason: 'approval_step_decided',
      });
      expect(await decide(b, id, 'APPROVE', 1)).toMatchObject({
        ok: true,
        value: {
          settled: true,
          approval: { state: 'APPROVED' },
          decision: { step: 1, verdict: 'APPROVE' },
        },
      });
      const row = await stored(id);
      expect(row.decisions.map((d) => d.step)).toEqual([0, 1]);
      expectConsistent(row);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'two holders of one step racing generated inserts: exactly one is accepted',
    async () => {
      const id = await newApproval(2);
      const both = await Promise.all([
        rawDecision(a, id, 'APPROVE', 0),
        rawDecision(b, id, 'APPROVE', 0),
      ]);
      expect(both.filter((o) => o.ok)).toHaveLength(1);
      expect(both.find((o) => !o.ok)).toEqual({
        ok: false,
        reason: 'unique_violation',
      });
      const row = await stored(id);
      expect(row.state).toBe('PENDING');
      expect(row.decisions).toHaveLength(1);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'refuses a step outside need, a negative step, an APPROVE naming no step, and a deadline decision naming a step (approval_step_out_of_range)',
    async () => {
      const id = await newApproval(2);
      expect(await decide(a, id, 'APPROVE', 2)).toEqual({
        ok: false,
        reason: 'approval_step_out_of_range',
      });
      expect(await decide(a, id, 'APPROVE', null)).toEqual({
        ok: false,
        reason: 'approval_step_out_of_range',
      });
      expect(await rawDecision(a, id, 'APPROVE', -1)).toEqual({
        ok: false,
        reason: 'approval_step_out_of_range',
      });
      expect(await rawDecision(a, id, 'REFUSE', 5)).toEqual({
        ok: false,
        reason: 'approval_step_out_of_range',
      });
      expect(await rawDecision(a, id, 'APPROVE', 0, 'DEADLINE')).toEqual({
        ok: false,
        reason: 'approval_step_out_of_range',
      });
      expect((await stored(id)).decisions).toEqual([]);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'a decision recorded with no step still records (the generated writes keep working)',
    async () => {
      const id = await newApproval(1);
      expect(await rawDecision(a, id, 'APPROVE', null)).toMatchObject({
        ok: true,
      });
      expect((await stored(id)).decisions).toEqual([
        { verdict: 'APPROVE', source: 'PERSON', step: null },
      ]);
    },
    SUITE_TIMEOUT_MS
  );
});

describe('decideApproval: settle from the rows, the invariants, the record', () => {
  it(
    'an unsettled refusal recorded earlier settles REFUSED on the next decision, whatever its verdict',
    async () => {
      const id = await newApproval(1);
      expect(await rawDecision(a, id, 'REFUSE', null)).toMatchObject({
        ok: true,
      });
      expect(await decide(b, id, 'APPROVE', 0)).toMatchObject({
        ok: true,
        value: { settled: true, approval: { state: 'REFUSED' } },
      });
      expectConsistent(await stored(id));
    },
    SUITE_TIMEOUT_MS
  );

  it(
    "refuses the requester's own decision, a decision on a decided approval, and an unknown approval, writing nothing",
    async () => {
      const id = await newApproval(1);
      expect(await decide(a, id, 'APPROVE', 0, undefined, requesterId)).toEqual(
        { ok: false, reason: 'approval_requester_decides' }
      );
      expect(await decide(a, id, 'REFUSE', null)).toMatchObject({ ok: true });
      expect(await decide(b, id, 'APPROVE', 0)).toEqual({
        ok: false,
        reason: 'approval_not_pending',
      });
      expect(await decide(a, randomUUID(), 'APPROVE', 0)).toEqual({
        ok: false,
        reason: 'approval_not_found',
      });
      expect((await stored(id)).decisions.map((d) => d.verdict)).toEqual([
        'REFUSE',
      ]);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    'refuses any principal but the service before reading anything',
    async () => {
      const id = await newApproval(1);
      const input: DecideApprovalInput = {
        approvalId: id,
        deciderId: randomUUID(),
        verdict: 'APPROVE',
        reason: '',
        step: 0,
      };
      await expect(decideApproval(a, USER, input)).rejects.toMatchObject({
        extensions: { code: 'FORBIDDEN' },
      });
      await expect(decideApproval(a, null, input)).rejects.toMatchObject({
        extensions: { code: 'UNAUTHENTICATED' },
      });
      expect((await stored(id)).decisions).toEqual([]);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    "records the decision and the settle on the audit trail with the approval's organisation, in the same transaction",
    async () => {
      const id = await newApproval(1);
      const deciderId = randomUUID();
      const result = await decide(a, id, 'APPROVE', 0, undefined, deciderId);
      expect(result.ok).toBe(true);
      const decisionId = (result as { value: { decision: { id: string } } })
        .value.decision.id;
      const audits = await a.auditLog.findMany({
        where: {
          operationName: 'decideApproval',
          recordId: { in: [decisionId, id] },
        },
        orderBy: { ledgerSeq: 'asc' },
        select: {
          modelName: true,
          operationType: true,
          recordId: true,
          userId: true,
          organizationId: true,
        },
      });
      expect(audits).toEqual([
        {
          modelName: 'ApprovalDecision',
          operationType: 'CREATE',
          recordId: decisionId,
          userId: deciderId,
          organizationId,
        },
        {
          modelName: 'Approval',
          operationType: 'UPDATE',
          recordId: id,
          userId: deciderId,
          organizationId,
        },
      ]);
    },
    SUITE_TIMEOUT_MS
  );
});
