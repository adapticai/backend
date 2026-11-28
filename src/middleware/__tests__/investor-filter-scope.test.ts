/**
 * The entity scope inside relation filters: the pure rewrite, on a small
 * schema shaped like the generated one. The served half (a hidden entity no
 * longer matched from a fund root, a visible one still matched) is
 * `src/tests/w3-backend-scope.test.ts`.
 */
import {
  GraphQLInputObjectType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLString,
  type GraphQLInputFieldConfigMap,
} from 'graphql';
import { describe, expect, it } from 'vitest';

import {
  holdsScopedRelationFilter,
  ordersByScopedRelationCount,
  relationFilterShape,
  rewriteWhere,
} from '../investor-filter-scope';

const StringFilter = new GraphQLInputObjectType({
  name: 'StringFilter',
  fields: { equals: { type: GraphQLString }, not: { type: GraphQLString } },
});
const where = (
  name: string,
  fields: () => GraphQLInputFieldConfigMap
): GraphQLInputObjectType => {
  const type: GraphQLInputObjectType = new GraphQLInputObjectType({
    name,
    fields: () => ({
      AND: { type: new GraphQLList(new GraphQLNonNull(type)) },
      OR: { type: new GraphQLList(new GraphQLNonNull(type)) },
      NOT: { type: new GraphQLList(new GraphQLNonNull(type)) },
      ...fields(),
    }),
  });
  return type;
};
const InvestorWhereInput: GraphQLInputObjectType = where(
  'InvestorWhereInput',
  () => ({
    name: { type: StringFilter },
  })
);
const InvestorRelationFilter = new GraphQLInputObjectType({
  name: 'InvestorRelationFilter',
  fields: {
    is: { type: InvestorWhereInput },
    isNot: { type: InvestorWhereInput },
  },
});
const HoldingWhereInput: GraphQLInputObjectType = where(
  'HoldingWhereInput',
  () => ({
    investor: { type: InvestorRelationFilter },
    fund: { type: FundRelationFilter },
  })
);
const HoldingListRelationFilter = new GraphQLInputObjectType({
  name: 'HoldingListRelationFilter',
  fields: {
    every: { type: HoldingWhereInput },
    some: { type: HoldingWhereInput },
    none: { type: HoldingWhereInput },
  },
});
const FundWhereInput: GraphQLInputObjectType = where('FundWhereInput', () => ({
  name: { type: StringFilter },
  holdings: { type: HoldingListRelationFilter },
}));
const FundRelationFilter: GraphQLInputObjectType = new GraphQLInputObjectType({
  name: 'FundRelationFilter',
  fields: () => ({
    is: { type: FundWhereInput },
    isNot: { type: FundWhereInput },
  }),
});
const HoldingOrderByRelationAggregateInput = new GraphQLInputObjectType({
  name: 'HoldingOrderByRelationAggregateInput',
  fields: { _count: { type: GraphQLString } },
});
const FundOrderByWithRelationInput = new GraphQLInputObjectType({
  name: 'FundOrderByWithRelationInput',
  fields: {
    name: { type: GraphQLString },
    holdings: { type: HoldingOrderByRelationAggregateInput },
  },
});

const S_INV = { officeOrganizationId: { equals: null } };
const S_HOLD = { investor: { is: S_INV } };
const scopeOf = (model: string): Record<string, unknown> | null =>
  model === 'Investor' ? S_INV : model === 'Holding' ? S_HOLD : null;
const scoped = (model: string): boolean => scopeOf(model) !== null;
const NAME = { name: { equals: 'Entity 2' } };

describe('relationFilterShape', () => {
  it('recognises to-one and to-many relation filters by their fields, and nothing else', () => {
    expect(relationFilterShape(InvestorRelationFilter)?.model).toBe('Investor');
    expect(relationFilterShape(HoldingListRelationFilter)?.model).toBe(
      'Holding'
    );
    expect(relationFilterShape(StringFilter)).toBeNull();
    expect(relationFilterShape(FundWhereInput)).toBeNull();
  });
});

describe('rewriteWhere', () => {
  it('ANDs the scope into some, none, is and isNot, and into every as OR [F, NOT S]', () => {
    expect(
      rewriteWhere(
        FundWhereInput,
        { holdings: { some: { investor: { is: NAME } } } },
        scopeOf
      )
    ).toEqual({
      holdings: {
        some: { AND: [{ investor: { is: { AND: [NAME, S_INV] } } }, S_HOLD] },
      },
    });
    expect(
      rewriteWhere(FundWhereInput, { holdings: { none: {} } }, scopeOf)
    ).toEqual({
      holdings: { none: { AND: [{}, S_HOLD] } },
    });
    expect(
      rewriteWhere(
        FundWhereInput,
        { holdings: { every: { investor: { isNot: NAME } } } },
        scopeOf
      )
    ).toEqual({
      holdings: {
        every: {
          OR: [
            { investor: { isNot: { AND: [NAME, S_INV] } } },
            { NOT: [S_HOLD] },
          ],
        },
      },
    });
  });

  it('reaches a filter through AND/OR/NOT lists and a relation path back to the scoped model', () => {
    const deep = {
      OR: [
        { fund: { is: { holdings: { some: { investor: { is: NAME } } } } } },
      ],
    };
    expect(rewriteWhere(HoldingWhereInput, deep, scopeOf)).toEqual({
      OR: [
        {
          fund: {
            is: {
              holdings: {
                some: {
                  AND: [{ investor: { is: { AND: [NAME, S_INV] } } }, S_HOLD],
                },
              },
            },
          },
        },
      ],
    });
  });

  it('leaves a filter on a model the reader sees whole, a scalar filter, and `is: null` exactly as given', () => {
    const plain = {
      name: { equals: 'Fund A' },
      holdings: { some: { fund: { is: { name: { equals: 'x' } } } } },
    };
    expect(rewriteWhere(FundWhereInput, plain, () => null)).toEqual(plain);
    expect(
      rewriteWhere(HoldingWhereInput, { investor: { is: null } }, scopeOf)
    ).toEqual({ investor: { is: null } });
  });

  it('does not mutate its input', () => {
    const input = { holdings: { some: { investor: { is: NAME } } } };
    const copy = JSON.parse(JSON.stringify(input)) as unknown;
    rewriteWhere(FundWhereInput, input, scopeOf);
    expect(input).toEqual(copy);
  });
});

describe('holdsScopedRelationFilter and ordersByScopedRelationCount', () => {
  it('finds a scoped relation filter or relation-count ordering anywhere in the tree', () => {
    expect(
      holdsScopedRelationFilter(
        FundWhereInput,
        { holdings: { some: {} } },
        scoped
      )
    ).toBe(true);
    expect(
      holdsScopedRelationFilter(
        FundWhereInput,
        { name: { equals: 'x' } },
        scoped
      )
    ).toBe(false);
    expect(
      holdsScopedRelationFilter(
        FundWhereInput,
        { AND: [{ holdings: { none: {} } }] },
        scoped
      )
    ).toBe(true);
    const orderBy = new GraphQLList(
      new GraphQLNonNull(FundOrderByWithRelationInput)
    );
    expect(
      ordersByScopedRelationCount(
        orderBy,
        [{ holdings: { _count: 'asc' } }],
        scoped
      )
    ).toBe(true);
    expect(
      ordersByScopedRelationCount(orderBy, [{ name: 'asc' }], scoped)
    ).toBe(false);
    expect(
      ordersByScopedRelationCount(
        orderBy,
        [{ holdings: { _count: 'asc' } }],
        () => false
      )
    ).toBe(false);
  });
});
