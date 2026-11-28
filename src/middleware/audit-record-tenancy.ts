/**
 * The organisation and investor an audit entry belongs to (GAP-MO-REC-04,
 * AG-27), read from the record the audited mutation wrote.
 *
 * A principal carries no organisation (`BackendPrincipal` is a user id and
 * roles), so the acting organisation is the one the mutated record names:
 *
 * 1. the record IS an organisation: its own id;
 * 2. the record names an organisation directly: the column of its relation to
 *    `Organization`, an owning office's first (an entity's `officeOrganizationId`
 *    before the manager register's `organizationId`), because the office is
 *    the entity's own organisation and the manager reaches its register's rows
 *    through their fund;
 * 3. else the record names a fund: that fund's organisation;
 * 4. else the record names an investor: that investor's office, else the
 *    organisation whose register it is on;
 * 5. else the record has a required parent that names one of these (a
 *    decision's approval, a message's conversation, a version's mandate):
 *    the parent's organisation, one hop only.
 *
 * The investor is the record itself when it is an `Investor`, else the
 * investor its relation to `Investor` names, else the investor a bare
 * `investorId` column names (an `Approval` keeps no foreign key to the entity
 * it is about). A record taking its organisation from a parent takes the
 * parent's investor too (a decision names its approval's investor).
 *
 * What the writer cannot read stays `null`, never a guess: a multi-row write
 * (no record id), a deleted row whose mutation result does not carry the
 * columns, a model with no path to an organisation, a model whose rows have
 * no `id` (their id is never known), a lookup that failed. A
 * failed lookup is logged; it never blocks the audit row, which is written
 * with the unknown left unknown.
 *
 * The columns are derived from the Prisma data model, so a model added later
 * is covered by its relations without a list to keep.
 *
 * @module middleware/audit-record-tenancy
 */

import { Prisma } from '@prisma/client';
import { logger } from '../utils/logger';

/** The two tenancy columns of an audit row. */
export interface AuditTenancy {
  readonly organizationId: string | null;
  readonly investorId: string | null;
}

/** Neither known. */
export const UNKNOWN_TENANCY: AuditTenancy = {
  organizationId: null,
  investorId: null,
};

/** How one model's row names its organisation, fund and investor. */
export interface TenancyColumns {
  /** Scalar columns of its relations to `Organization`, in precedence order. */
  readonly organization: readonly string[];
  /** Scalar column of its relation to `Fund`, if any. */
  readonly fund: string | null;
  /** Scalar column of its relation to `Investor`, if any (not an entity's parent). */
  readonly investor: string | null;
  /**
   * For a model that names none of the three: the column of its required
   * relation to a parent that does (a decision's approval, a message's
   * conversation, a version's mandate), whose organisation the entry takes.
   */
  readonly parent?: { readonly column: string; readonly model: string } | null;
}

/** The slice of the Prisma data model this module reads. */
export interface DataModelField {
  readonly name: string;
  readonly kind: string;
  readonly type: string;
  readonly isList: boolean;
  readonly isRequired?: boolean;
  readonly relationFromFields?: readonly string[] | null;
}

/** One model of the Prisma data model. */
export interface DataModelModel {
  readonly name: string;
  readonly fields: readonly DataModelField[];
}

const ORGANIZATION = 'Organization';
const FUND = 'Fund';
const INVESTOR = 'Investor';

/** The scalar column of each to-one relation to `target`, in schema order. */
function relationColumns(model: DataModelModel, target: string): string[] {
  const columns: string[] = [];
  for (const field of model.fields) {
    if (field.kind !== 'object' || field.type !== target || field.isList)
      continue;
    const from = field.relationFromFields ?? [];
    if (from.length === 1) columns.push(from[0]);
  }
  return columns;
}

/**
 * How a model's row names its organisation, fund and investor.
 *
 * @param model - The model, from the Prisma data model.
 * @returns Its tenancy columns.
 */
export function tenancyColumnsOf(model: DataModelModel): TenancyColumns {
  const organization = relationColumns(model, ORGANIZATION);
  // An owning office's column first: the office is the row's own organisation.
  organization.sort(
    (a, b) => Number(b.startsWith('office')) - Number(a.startsWith('office'))
  );
  const fund = relationColumns(model, FUND)[0] ?? null;
  const investor =
    model.name === INVESTOR
      ? null
      : (relationColumns(model, INVESTOR)[0] ?? bareInvestorColumn(model));
  return { organization, fund, investor };
}

/**
 * The models whose `investorId` describes another record rather than naming
 * the investor the row belongs to: an audit entry's columns are the entry's
 * subject, never read as its own tenancy.
 */
const NOT_A_RECORD_OF_AN_INVESTOR: ReadonlySet<string> = new Set(['AuditLog']);

/**
 * A scalar `investorId` column with no relation to `Investor` behind it. A
 * row that names an investor by id without a foreign key (an approval
 * outlives the entity it is about, so it keeps no relation) still names that
 * investor, and its audit entry must say so.
 */
function bareInvestorColumn(model: DataModelModel): string | null {
  if (NOT_A_RECORD_OF_AN_INVESTOR.has(model.name)) return null;
  const field = model.fields.find(
    (candidate) => candidate.name === 'investorId' && candidate.kind === 'scalar' && candidate.type === 'String' && !candidate.isList
  );
  return field ? field.name : null;
}

/** Whether a model's own row names an organisation, a fund or an investor. */
function namesTenancy(model: DataModelModel, columns: TenancyColumns): boolean {
  return model.name === ORGANIZATION || columns.organization.length > 0 || columns.fund !== null || columns.investor !== null;
}

/**
 * Tenancy columns of every model, by name. A model whose row names none of
 * the three takes its organisation from the first required parent (in
 * schema order) whose row does; one hop only, so the entry never names an
 * organisation two relations away.
 */
export function tenancyColumnsByModel(
  models: readonly DataModelModel[]
): ReadonlyMap<string, TenancyColumns> {
  const own = new Map(models.map((model) => [model.name, tenancyColumnsOf(model)]));
  const byName = new Map(models.map((model) => [model.name, model]));
  const out = new Map<string, TenancyColumns>();
  for (const model of models) {
    const columns = own.get(model.name) as TenancyColumns;
    if (namesTenancy(model, columns) || model.name === INVESTOR) {
      out.set(model.name, columns);
      continue;
    }
    let parent: { column: string; model: string } | null = null;
    for (const field of model.fields) {
      const from = field.relationFromFields ?? [];
      if (field.kind !== 'object' || field.isList || field.isRequired !== true || from.length !== 1) continue;
      const target = byName.get(field.type);
      const targetColumns = own.get(field.type);
      if (target && targetColumns && field.type !== model.name && namesTenancy(target, targetColumns)) {
        parent = { column: from[0], model: field.type };
        break;
      }
    }
    out.set(model.name, { ...columns, parent });
  }
  return out;
}

const COLUMNS: ReadonlyMap<string, TenancyColumns> = tenancyColumnsByModel(
  Prisma.dmmf.datamodel.models as unknown as readonly DataModelModel[]
);

/** A row's value for a column: a string, `null` when it holds none, `undefined` when not read. */
function columnValue(
  row: Record<string, unknown> | null,
  column: string
): string | null | undefined {
  if (!row || !(column in row)) return undefined;
  const value = row[column];
  return typeof value === 'string' ? value : null;
}

/** The narrow Prisma surface the lookups use. */
export interface TenancyPrismaClient {
  fund: {
    findUnique(args: {
      where: { id: string };
      select: { organizationId: true };
    }): Promise<{ organizationId: string } | null>;
  };
  investor: {
    findUnique(args: {
      where: { id: string };
      select: { officeOrganizationId: true; organizationId: true };
    }): Promise<{
      officeOrganizationId: string | null;
      organizationId: string | null;
    } | null>;
  };
}

/** A model delegate's `findUnique`, as the record re-read needs it. */
type RecordReader = (args: {
  where: { id: string };
  select: Record<string, true>;
}) => Promise<Record<string, unknown> | null>;

function readerFor(prisma: unknown, model: string): RecordReader | null {
  if (prisma === null || typeof prisma !== 'object') return null;
  const delegate = (prisma as Record<string, unknown>)[
    model.charAt(0).toLowerCase() + model.slice(1)
  ];
  if (delegate === null || typeof delegate !== 'object') return null;
  const findUnique = (delegate as { findUnique?: unknown }).findUnique;
  return typeof findUnique === 'function'
    ? (findUnique.bind(delegate) as RecordReader)
    : null;
}

/** What the audit writer knows about the mutated record. */
export interface AuditedRecord {
  /** The mutated model. */
  readonly modelName: string;
  /** The record's id, or `'unknown'` (a multi-row write, a result without one). */
  readonly recordId: string;
  /** Whether the record was deleted (it can then no longer be read back). */
  readonly deleted: boolean;
  /** The mutation's result row, when the response carries one. */
  readonly result: Record<string, unknown> | null;
}

const UNKNOWN_ID = 'unknown';

/**
 * The organisation and investor of the record an audited mutation wrote.
 *
 * A record that still exists is read back from the database by id; a
 * deleted one only from the mutation's result, whose columns the caller must
 * have selected under their own names. Never throws: a failed read is logged
 * and leaves its column `null`.
 *
 * @param prisma - The request's Prisma client.
 * @param record - The audited record.
 * @param columnsByModel - Tenancy columns per model; defaults to the generated data model's.
 * @returns The entry's organisation and investor.
 */
export async function resolveAuditTenancy(
  prisma: unknown,
  record: AuditedRecord,
  columnsByModel: ReadonlyMap<string, TenancyColumns> = COLUMNS
): Promise<AuditTenancy> {
  const { modelName, recordId } = record;
  const known = recordId !== UNKNOWN_ID;
  if (modelName === ORGANIZATION)
    return { organizationId: known ? recordId : null, investorId: null };
  const columns = columnsByModel.get(modelName);
  if (!columns) return UNKNOWN_TENANCY;
  const wanted = [
    ...columns.organization,
    ...(columns.fund ? [columns.fund] : []),
    ...(columns.investor ? [columns.investor] : []),
  ];
  if (modelName === INVESTOR)
    wanted.push(
      ...['officeOrganizationId', 'organizationId'].filter(
        (c) => !wanted.includes(c)
      )
    );
  if (columns.parent) wanted.push(columns.parent.column);
  if (wanted.length === 0)
    return {
      organizationId: null,
      investorId: modelName === INVESTOR && known ? recordId : null,
    };

  try {
    // A row that still exists is read back from the database, the record's
    // own state; only a deleted row, which can no longer be read, is taken
    // from the mutation's result (its unaliased columns, see `ownColumns`).
    let row: Record<string, unknown> | null = record.deleted ? record.result : null;
    if (!record.deleted && known) {
      const read = readerFor(prisma, modelName);
      if (read) {
        row = await read({
          where: { id: recordId },
          select: Object.fromEntries(wanted.map((c) => [c, true])),
        });
      }
    }

    if (columns.parent) {
      const parentId = columnValue(row, columns.parent.column);
      if (!parentId) return UNKNOWN_TENANCY;
      return await resolveAuditTenancy(
        prisma,
        { modelName: columns.parent.model, recordId: parentId, deleted: false, result: null },
        columnsByModel
      );
    }

    const investorId =
      modelName === INVESTOR
        ? known
          ? recordId
          : null
        : columns.investor
          ? (columnValue(row, columns.investor) ?? null)
          : null;

    for (const column of columns.organization) {
      const value = columnValue(row, column);
      if (value) return { organizationId: value, investorId };
    }
    const client = prisma as TenancyPrismaClient;
    const fundId = columns.fund ? columnValue(row, columns.fund) : null;
    if (fundId) {
      const fund = await client.fund.findUnique({
        where: { id: fundId },
        select: { organizationId: true },
      });
      return { organizationId: fund?.organizationId ?? null, investorId };
    }
    if (investorId && modelName !== INVESTOR) {
      const investor = await client.investor.findUnique({
        where: { id: investorId },
        select: { officeOrganizationId: true, organizationId: true },
      });
      return {
        organizationId:
          investor?.officeOrganizationId ?? investor?.organizationId ?? null,
        investorId,
      };
    }
    return { organizationId: null, investorId };
  } catch (error) {
    logger.error(
      "Audit logger: could not read the audited record's organisation; the entry keeps it unknown",
      {
        modelName,
        recordId,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    return UNKNOWN_TENANCY;
  }
}

/**
 * The models whose audit entries can never name an organisation: no relation
 * to `Organization`, `Fund` or `Investor`, and not `Organization` itself.
 * Their entries' `organizationId` is always `null`.
 *
 * @param models - The Prisma data model's models.
 * @returns Their names, sorted.
 */
export function modelsWithoutOrganization(
  models: readonly DataModelModel[]
): string[] {
  const byModel = tenancyColumnsByModel(models);
  return models
    .filter((model) => {
      if (model.name === ORGANIZATION || model.name === INVESTOR) return false;
      const columns = byModel.get(model.name) as TenancyColumns;
      return (
        columns.organization.length === 0 &&
        columns.fund === null &&
        columns.investor === null &&
        !columns.parent
      );
    })
    .map((model) => model.name)
    .sort();
}
