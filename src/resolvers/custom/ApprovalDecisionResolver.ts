/**
 * The `decideApproval` mutation (W4-BACKEND-APPROVAL-SETTLE): one person's
 * decision on an approval and the state it settles, in one transaction under
 * the approval row lock (`./approval-decision-service.ts`).
 *
 * Service-principal only, in every mode: the resolver checks the principal
 * itself, and the mutation guard lists the field among the service-only,
 * always-enforced targets (`SERVICE_PRINCIPAL_ONLY_MODELS`,
 * `ALWAYS_ENFORCED_MUTATION_MODELS` in src/auth/mutation-authorization.ts),
 * so neither layer depends on the other's configuration. The decider is an
 * argument, so an admin token deciding as anyone is refused too.
 *
 * A refusal is `BAD_USER_INPUT` with the invariant in `extensions.reason`,
 * which the production error sanitizer keeps (`DECISION_INVARIANTS`).
 *
 * @module resolvers/custom/ApprovalDecisionResolver
 */

import * as TypeGraphQL from 'type-graphql';
import { GraphQLError } from 'graphql';

import type { BackendPrincipal } from '../../auth/token-verifier';
import { ApprovalState } from '../../generated/typegraphql-prisma/enums/ApprovalState';
import { ApprovalVerdict } from '../../generated/typegraphql-prisma/enums/ApprovalVerdict';
import { getPrismaFromContext } from '../../generated/typegraphql-prisma/helpers';
import {
  ApprovalDecisionInputError,
  ApprovalDecisionRefusal,
  decideApproval,
  type ApprovalDecisionPrisma,
} from './approval-decision-service';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;

/** The approval as the decision left it. */
@TypeGraphQL.ObjectType('DecidedApproval', {})
export class DecidedApproval {
  @TypeGraphQL.Field((_type) => String)
  id!: string;

  @TypeGraphQL.Field((_type) => ApprovalState)
  state!: ApprovalState;

  @TypeGraphQL.Field((_type) => Date, {
    nullable: true,
    description: 'When the approval left PENDING; null while pending.',
  })
  decidedAt!: Date | null;
}

/** The decision recorded. */
@TypeGraphQL.ObjectType('RecordedApprovalDecision', {})
export class RecordedApprovalDecision {
  @TypeGraphQL.Field((_type) => String)
  id!: string;

  @TypeGraphQL.Field((_type) => TypeGraphQL.Int, { nullable: true })
  step!: number | null;

  @TypeGraphQL.Field((_type) => ApprovalVerdict)
  verdict!: ApprovalVerdict;

  @TypeGraphQL.Field((_type) => Date)
  at!: Date;
}

/** What `decideApproval` answers. */
@TypeGraphQL.ObjectType('DecideApprovalResult', {})
export class DecideApprovalResult {
  @TypeGraphQL.Field((_type) => DecidedApproval)
  approval!: DecidedApproval;

  @TypeGraphQL.Field((_type) => RecordedApprovalDecision)
  decision!: RecordedApprovalDecision;

  @TypeGraphQL.Field((_type) => Boolean, {
    description: 'Whether this decision moved the approval out of PENDING.',
  })
  settled!: boolean;
}

/** GraphQL context fields the resolver reads. */
interface DecideContext {
  principal?: BackendPrincipal | null;
  prisma?: unknown;
}

/** The decision mutation. See the module documentation. */
@TypeGraphQL.Resolver()
export class ApprovalDecisionResolver {
  @TypeGraphQL.Mutation((_returns) => DecideApprovalResult, {
    description:
      "Record a person's decision on an approval and settle it in one transaction under the approval row lock: REFUSED on any refusal, APPROVED when every step of `need` has a person's APPROVE, otherwise PENDING. An APPROVE names its 0-based step. Service-principal only.",
  })
  async decideApproval(
    @TypeGraphQL.Arg('approvalId', (_type) => TypeGraphQL.ID)
    approvalId: string,
    @TypeGraphQL.Arg('deciderId', (_type) => TypeGraphQL.ID) deciderId: string,
    @TypeGraphQL.Arg('verdict', (_type) => ApprovalVerdict)
    verdict: ApprovalVerdict,
    @TypeGraphQL.Arg('reason', (_type) => String) reason: string,
    @TypeGraphQL.Arg('step', (_type) => TypeGraphQL.Int, { nullable: true })
    step: number | null | undefined,
    @TypeGraphQL.Ctx() ctx: DecideContext
  ): Promise<DecideApprovalResult> {
    try {
      const outcome = await decideApproval(
        getPrismaFromContext(ctx) as ApprovalDecisionPrisma,
        ctx.principal,
        { approvalId, deciderId, verdict, reason, step: step ?? null }
      );
      return {
        approval: {
          id: outcome.approval.id,
          state: ApprovalState[outcome.approval.state],
          decidedAt: outcome.approval.decidedAt,
        },
        decision: {
          id: outcome.decision.id,
          step: outcome.decision.step,
          verdict: ApprovalVerdict[outcome.decision.verdict],
          at: outcome.decision.at,
        },
        settled: outcome.settled,
      };
    } catch (error: unknown) {
      if (error instanceof ApprovalDecisionRefusal) {
        throw new GraphQLError(error.message, {
          extensions: {
            code: 'BAD_USER_INPUT',
            reason: error.reason,
            http: { status: HTTP_CONFLICT },
          },
        });
      }
      if (error instanceof ApprovalDecisionInputError) {
        throw new GraphQLError(error.message, {
          extensions: {
            code: 'BAD_USER_INPUT',
            http: { status: HTTP_BAD_REQUEST },
          },
        });
      }
      throw error;
    }
  }
}
