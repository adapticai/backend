/**
 * The reader's entity scope inside every relation filter that reaches an
 * office entity or one of its records.
 *
 * A root's scope holds the rows it returns, not the rows its `where` tests.
 * `funds(where: { holdings: { some: { investor: { is: { name: … } } } } })`
 * returned a fund exactly when a holding of a hidden entity carried that
 * name, so any reader could test a hidden entity's ordinary columns from a
 * fund root, and from any root a relation path reaches one (`holdings →
 * fund → holdings → investor` from an investor root). This module rewrites
 * each such filter so it tests only the rows the reader may see, with S the
 * reader's read scope of the filtered model:
 *
 * | operator                       | rewritten to          |
 * | ------------------------------ | --------------------- |
 * | `some`, `none`, `is`, `isNot`  | `AND: [F, S]`         |
 * | `every`                        | `OR: [F, NOT: [S]]`   |
 *
 * so `some` asks for a visible row matching F, `none` for no visible row
 * matching F, `every` for every visible row matching F, `is` for a visible
 * related row matching F, and `isNot` treats a hidden related row as matching
 * nothing. A filter on a model the reader sees whole is left as it is.
 *
 * Relation filter types are recognised by their shape in the served schema
 * (an input whose fields are `is`/`isNot`, or `every`/`some`/`none`, each of
 * one model's `WhereInput`), so a relation added later is covered without a
 * list to keep. Fragments are in the filter-object form the argument
 * conversion reads (see `eq` in `src/auth/tenancy-scope.ts`), lists for every
 * `AND`, `OR` and `NOT`.
 *
 * Ordering by the size of such a relation (`orderBy: { holdings: { _count } }`)
 * would rank parents by how many hidden rows they hold, and Prisma's relation
 * ordering takes no filter, so {@link ordersByScopedRelationCount} names it
 * for the middleware to refuse.
 *
 * @module middleware/investor-filter-scope
 */

import {
  getNamedType,
  isInputObjectType,
  type GraphQLInputObjectType,
  type GraphQLInputType,
  type GraphQLNamedType,
} from 'graphql';

import type { WhereFragment } from '../auth/tenancy-scope';

/** The operators of a to-one and a to-many relation filter. */
const TO_ONE: readonly string[] = ['is', 'isNot'];
const TO_MANY: readonly string[] = ['every', 'some', 'none'];

/** A relation filter type: which model it filters, through which `WhereInput`. */
export interface RelationFilterShape {
  readonly model: string;
  readonly whereType: GraphQLInputObjectType;
}

const WHERE_SUFFIX = 'WhereInput';
const RELATION_AGGREGATE_SUFFIX = 'OrderByRelationAggregateInput';

/** The model a `<Model>WhereInput` type filters, or `null`. */
function whereModel(type: GraphQLNamedType): string | null {
  if (!isInputObjectType(type) || !type.name.endsWith(WHERE_SUFFIX)) return null;
  return type.name.slice(0, -WHERE_SUFFIX.length);
}

const shapes = new WeakMap<GraphQLInputObjectType, RelationFilterShape | null>();

/**
 * The relation filter a type is, by its shape: every field one of `is`/`isNot`
 * (or `every`/`some`/`none`), all of one model's `WhereInput`.
 *
 * @param type - A named input type of the served schema.
 * @returns Its shape, or `null` when it is not a relation filter.
 */
export function relationFilterShape(type: GraphQLNamedType): RelationFilterShape | null {
  if (!isInputObjectType(type)) return null;
  const known = shapes.get(type);
  if (known !== undefined) return known;
  const fields = Object.values(type.getFields());
  const names = fields.map((field) => field.name);
  const isRelationFilter =
    fields.length > 0 && (names.every((name) => TO_ONE.includes(name)) || names.every((name) => TO_MANY.includes(name)));
  let shape: RelationFilterShape | null = null;
  if (isRelationFilter) {
    const inner = fields.map((field) => getNamedType(field.type));
    const model = whereModel(inner[0]);
    if (model !== null && inner.every((candidate) => candidate === inner[0])) {
      shape = { model, whereType: inner[0] as GraphQLInputObjectType };
    }
  }
  shapes.set(type, shape);
  return shape;
}

/** The read scope of a filtered model, or `null` when the reader sees it whole. */
export type ScopeOf = (model: string) => WhereFragment | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether an argument value holds a relation filter on a scoped model
 * anywhere in its tree (decides whether the reader's scope must be resolved).
 *
 * @param type - The argument's declared input type.
 * @param value - The argument's value.
 * @param scoped - Whether a model is scoped for this reader.
 * @returns Whether one is present.
 */
export function holdsScopedRelationFilter(
  type: GraphQLInputType,
  value: unknown,
  scoped: (model: string) => boolean
): boolean {
  const named = getNamedType(type);
  if (!isInputObjectType(named)) return false;
  const items: unknown[] = Array.isArray(value) ? value : [value];
  const shape = relationFilterShape(named);
  const fields = named.getFields();
  return items.some((item) => {
    if (!isRecord(item)) return false;
    if (shape !== null && scoped(shape.model)) return true;
    return Object.keys(item).some((key) => {
      const field = fields[key];
      return field !== undefined && item[key] !== undefined && holdsScopedRelationFilter(field.type, item[key], scoped);
    });
  });
}

/** One relation filter's operators rewritten, each operand rewritten first. */
function rewriteRelationFilter(
  shape: RelationFilterShape,
  value: Record<string, unknown>,
  scopeOf: ScopeOf
): Record<string, unknown> {
  const scope = scopeOf(shape.model);
  const out: Record<string, unknown> = {};
  for (const [operator, operand] of Object.entries(value)) {
    if (!isRecord(operand)) {
      // `is: null` asks whether the relation is unset; it names no row.
      out[operator] = operand;
      continue;
    }
    const inner = rewriteWhere(shape.whereType, operand, scopeOf);
    if (scope === null) {
      out[operator] = inner;
    } else if (operator === 'every') {
      out[operator] = { OR: [inner, { NOT: [scope] }] };
    } else {
      out[operator] = { AND: [inner, scope] };
    }
  }
  return out;
}

/**
 * An input value with every relation filter on a scoped model rewritten to
 * the reader's scope (see the module table). Returns a new value; the input
 * is not mutated.
 *
 * @param type - The value's declared input type.
 * @param value - The value.
 * @param scopeOf - The reader's read scope of each model.
 * @returns The rewritten value.
 */
export function rewriteWhere(type: GraphQLInputType | GraphQLNamedType, value: unknown, scopeOf: ScopeOf): unknown {
  const named = getNamedType(type);
  if (!isInputObjectType(named)) return value;
  if (Array.isArray(value)) return value.map((item) => rewriteWhere(named, item, scopeOf));
  if (!isRecord(value)) return value;
  const shape = relationFilterShape(named);
  if (shape !== null) return rewriteRelationFilter(shape, value, scopeOf);
  const fields = named.getFields();
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const field = fields[key];
    out[key] = field === undefined ? child : rewriteWhere(field.type, child, scopeOf);
  }
  return out;
}

/**
 * Whether an argument value orders by the size of a relation to a scoped
 * model (`{ holdings: { _count: asc } }`), anywhere in its tree.
 *
 * @param type - The argument's declared input type.
 * @param value - The argument's value.
 * @param scoped - Whether a model is scoped for this reader.
 * @returns Whether it does.
 */
export function ordersByScopedRelationCount(
  type: GraphQLInputType,
  value: unknown,
  scoped: (model: string) => boolean
): boolean {
  const named = getNamedType(type);
  if (!isInputObjectType(named)) return false;
  const items: unknown[] = Array.isArray(value) ? value : [value];
  const fields = named.getFields();
  return items.some((item) => {
    if (!isRecord(item)) return false;
    return Object.keys(item).some((key) => {
      const field = fields[key];
      if (field === undefined || item[key] === undefined || item[key] === null) return false;
      const child = getNamedType(field.type).name;
      if (child.endsWith(RELATION_AGGREGATE_SUFFIX) && scoped(child.slice(0, -RELATION_AGGREGATE_SUFFIX.length))) {
        return true;
      }
      return ordersByScopedRelationCount(field.type, item[key], scoped);
    });
  });
}
