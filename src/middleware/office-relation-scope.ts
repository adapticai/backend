/**
 * The office-entity scope on the reads that reach an entity's records from
 * another root: a relation list (`Fund.holdings`) and a relation count
 * (`Organization._count.investors`).
 *
 * The root reads of `Investor`, `Holding`, `InvestorTransaction`,
 * `InvestorDocument` and `TaxDocument` are held to the reader's entity scope
 * (`buildScopeWhere`). A relation of another model reaching the same rows
 * was not: a fund's `holdings` served an office entity's holding, and its
 * `investorId`, to a reader who may not see that entity, and its `investor`
 * then answered `null` on a non-null field; an organisation's `_count`
 * counted entities hidden from the reader. This module supplies what the
 * tenancy middleware needs to apply the root's scope there too:
 *
 * - which relation counts reach these models, and of which parent
 *   ({@link countedRecordRelation}), read from the Prisma data model;
 * - a hidden mark on a `_count` result naming the row it counts for
 *   ({@link markCountParent}), because the count's own resolver sees only the
 *   numbers.
 *
 * @module middleware/office-relation-scope
 */

import { Prisma } from '@prisma/client';
import { INVESTOR_RECORD_MODELS } from '../auth/tenancy-scope';

/** A relation count that counts office entities or their records. */
export interface CountedRecordRelation {
  /** The parent model (`Organization`). */
  readonly parent: string;
  /** The parent's primary-key field (`id`). */
  readonly parentKey: string;
  /** The counted relation (`investors`). */
  readonly relation: string;
  /** The counted model (`Investor`). */
  readonly target: string;
}

/** The slice of the Prisma data model read here. */
interface DataModel {
  readonly models: ReadonlyArray<{
    readonly name: string;
    readonly fields: ReadonlyArray<{
      readonly name: string;
      readonly kind: string;
      readonly type: string;
      readonly isList: boolean;
      readonly isId: boolean;
    }>;
  }>;
}

/**
 * Every relation count of an office entity or its records, keyed by the
 * count type and field GraphQL resolves (`OrganizationCount.investors`).
 *
 * @param dataModel - The Prisma data model.
 * @returns The counted relations.
 */
export function countedRecordRelations(
  dataModel: DataModel
): ReadonlyMap<string, CountedRecordRelation> {
  const relations = new Map<string, CountedRecordRelation>();
  for (const model of dataModel.models) {
    // An entity's own records are its own: when the entity is served, so are they.
    if (model.name === 'Investor') continue;
    const key = model.fields.find((field) => field.isId);
    if (!key) continue;
    for (const field of model.fields) {
      if (
        field.kind !== 'object' ||
        !field.isList ||
        !INVESTOR_RECORD_MODELS.has(field.type)
      )
        continue;
      relations.set(`${model.name}Count.${field.name}`, {
        parent: model.name,
        parentKey: key.name,
        relation: field.name,
        target: field.type,
      });
    }
  }
  return relations;
}

const COUNTED: ReadonlyMap<string, CountedRecordRelation> =
  countedRecordRelations(Prisma.dmmf.datamodel as unknown as DataModel);

/** The model types whose `_count` holds a {@link CountedRecordRelation}. */
const COUNT_PARENTS: ReadonlySet<string> = new Set(
  [...COUNTED.values()].map((relation) => relation.parent)
);

/**
 * The counted relation a `<Model>Count` field resolves, or `null`.
 *
 * @param typeName - The count type (`OrganizationCount`).
 * @param fieldName - The count field (`investors`).
 */
export function countedRecordRelation(
  typeName: string,
  fieldName: string
): CountedRecordRelation | null {
  return COUNTED.get(`${typeName}.${fieldName}`) ?? null;
}

/** Whether a model type's `_count` counts office entities or their records. */
export function countsRecords(typeName: string): boolean {
  return COUNT_PARENTS.has(typeName);
}

/** The hidden mark naming the row a `_count` result counts for. */
const COUNT_PARENT = Symbol('countParent');

/** The row a `_count` result counts for. */
export interface CountParent {
  readonly model: string;
  readonly id: unknown;
}

/**
 * Mark a `_count` result with the row it counts for. The mark is a symbol, so
 * it is never serialised into the response.
 *
 * @param result - The `_count` field's value.
 * @param parent - The row whose relations it counts.
 * @returns The same value.
 */
export function markCountParent(result: unknown, parent: CountParent): unknown {
  if (result !== null && typeof result === 'object') {
    Object.defineProperty(result, COUNT_PARENT, {
      value: parent,
      enumerable: false,
    });
  }
  return result;
}

/**
 * The row a `_count` result was marked with, or `null` when unmarked.
 *
 * @param countRoot - The value a count field resolves on.
 */
export function countParentOf(countRoot: unknown): CountParent | null {
  if (countRoot === null || typeof countRoot !== 'object') return null;
  const mark = (countRoot as Record<symbol, unknown>)[COUNT_PARENT];
  return mark !== null && typeof mark === 'object'
    ? (mark as CountParent)
    : null;
}
