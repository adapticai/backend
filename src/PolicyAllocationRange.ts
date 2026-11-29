
  
import { PolicyAllocationRange as PolicyAllocationRangeType } from './generated/typegraphql-prisma/models/PolicyAllocationRange';
import { getApolloClient, ApolloClientType, NormalizedCacheObject, getApolloModules } from './client';
import { removeUndefinedProps } from './utils';
import { logger } from './utils/logger';
  
  /**
   * CRUD operations for the PolicyAllocationRange model.
   */

  const selectionSet = `
    
  id
  policyVersionId
  assetClass
  minPct
  targetPct
  maxPct

  `;

  export const PolicyAllocationRange = {

    /**
     * Create a new PolicyAllocationRange record.
     * @param props - Properties for the new record.
     * @param client - Apollo Client instance.
     * @returns The created PolicyAllocationRange or null.
     */

    /**
     * Create a new PolicyAllocationRange record.
     * Enhanced with connection resilience against Prisma connection errors.
     * @param props - Properties for the new record.
     * @param globalClient - Apollo Client instance.
     * @returns The created PolicyAllocationRange or null.
     */
    async create(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyAllocationRangeType> {
      // Maximum number of retries for database connection issues
      const MAX_RETRIES = 3;
      let retryCount = 0;
      let lastError: unknown = null;

      // Retry loop to handle potential database connection issues
      while (retryCount < MAX_RETRIES) {
        try {
          const [modules, client] = await Promise.all([
            getApolloModules(),
            globalClient
              ? Promise.resolve(globalClient)
              : getApolloClient()
          ]);

          const { gql, ApolloError } = modules;

          const CREATE_ONE_POLICYALLOCATIONRANGE = gql`
              mutation createOnePolicyAllocationRange($data: PolicyAllocationRangeCreateInput!) {
                createOnePolicyAllocationRange(data: $data) {
                  ${selectionSet}
                }
              }
           `;

          const variables = {
            data: {
                assetClass: props.assetClass !== undefined ? props.assetClass : undefined,
  minPct: props.minPct !== undefined ? props.minPct : undefined,
  targetPct: props.targetPct !== undefined ? props.targetPct : undefined,
  maxPct: props.maxPct !== undefined ? props.maxPct : undefined,
  policyVersion: props.policyVersion ? 
    typeof props.policyVersion === 'object' && Object.keys(props.policyVersion).length === 1 && Object.keys(props.policyVersion)[0] === 'id'
    ? { connect: {
        id: props.policyVersion.id
        }
      }
    : { connectOrCreate: {
      where: {
        id: props.policyVersion.id !== undefined ? props.policyVersion.id : undefined,
        mandateVersionId: props.policyVersion.mandateVersionId !== undefined ? props.policyVersion.mandateVersionId : undefined,
        officeId: props.policyVersion.officeId !== undefined ? {
            equals: props.policyVersion.officeId 
           } : undefined,
      },
      create: {
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives 
           } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? props.policyVersion.maxDrawdownPct : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? props.policyVersion.volTargetPct : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? props.policyVersion.liquidityFloorPct : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons 
           } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions 
           } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? props.policyVersion.principalThreshold : undefined,
        currency: props.policyVersion.currency !== undefined ? props.policyVersion.currency : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
    }
  } : undefined,

            },
          };

          const filteredVariables = removeUndefinedProps(variables);

          const response = await client.mutate({
            mutation: CREATE_ONE_POLICYALLOCATIONRANGE,
            variables: filteredVariables,
            // Don't cache mutations, but ensure we're using the freshest context
            fetchPolicy: 'no-cache'
          });

          if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
          if (response && response.data && response.data.createOnePolicyAllocationRange) {
            return response.data.createOnePolicyAllocationRange;
          } else {
            return null as unknown as PolicyAllocationRangeType;
          }
        } catch (caughtError: unknown) {
          const error = caughtError as Error & { networkError?: { message?: string } };
          lastError = error;

          // Check for constraint violations FIRST - these are NEVER retryable
          const isConstraintViolation =
            error.message?.includes('violates check constraint') ||
            error.message?.includes('violates unique constraint') ||
            error.message?.includes('violates foreign key constraint') ||
            error.message?.includes('unique constraint') ||
            error.message?.includes('23514') ||
            error.message?.includes('23505') ||
            error.message?.includes('P2002') ||
            error.message?.includes('P2003');

          if (isConstraintViolation) {
            const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
            logger.error("Non-retryable constraint violation in createOnePolicyAllocationRange", {
              operation: 'createOnePolicyAllocationRange',
              model: 'PolicyAllocationRange',
              error: String(error),
              constraintName: constraintMatch ? constraintMatch[1] : undefined,
              errorCategory: 'CONSTRAINT_VIOLATION',
              isRetryable: false,
            });
            throw error;
          }

          // Check if this is a database connection error that we should retry.
          // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
          // pool exhaustion, and transient gateway statuses. Must stay consistent
          // with the transient classifier in client.ts (onError link + enqueueOperation).
          const isConnectionError =
            error.message?.includes('Server has closed the connection') ||
            error.message?.includes('Cannot reach database server') ||
            error.message?.includes('Connection timed out') ||
            error.message?.includes('aborted due to timeout') ||
            error.message?.includes('TimeoutError') ||
            error.message?.includes('fetch failed') ||
            error.message?.includes('socket hang up') ||
            error.message?.includes('ECONNRESET') ||
            error.message?.includes('ECONNREFUSED') ||
            error.message?.includes('ETIMEDOUT') ||
            error.message?.includes('Connection pool timeout') ||
            error.message?.includes('P2024') ||
            error.message?.includes('status code 408') ||
            error.message?.includes('status code 502') ||
            error.message?.includes('status code 503') ||
            error.message?.includes('status code 504') ||
            error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
            (error.networkError && (
              error.networkError.message?.includes('Failed to fetch') ||
              error.networkError.message?.includes('fetch failed') ||
              error.networkError.message?.includes('aborted due to timeout') ||
              error.networkError.message?.includes('TimeoutError')
            ));

          if (isConnectionError && retryCount < MAX_RETRIES - 1) {
            retryCount++;
            const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
            logger.warn("Database connection error in createOnePolicyAllocationRange, retrying...", {
              operation: 'createOnePolicyAllocationRange',
              model: 'PolicyAllocationRange',
              attempt: retryCount,
              maxRetries: MAX_RETRIES,
            });
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }

          // Log structured error details and rethrow.
          // Demote transient failures to WARN with explicit transient+recoveryHint
          // metadata so log analytics can distinguish recoverable upstream retries
          // from true defects.
          if (isConnectionError) {
            logger.warn("Database create operation failed (transient after retries)", {
              operation: 'createOnePolicyAllocationRange',
              model: 'PolicyAllocationRange',
              error: String(error),
              isRetryable: true,
              transient: true,
              recoveryHint: "Upstream caller should retry on next cycle",
            });
          } else {
            logger.error("Database create operation failed", {
              operation: 'createOnePolicyAllocationRange',
              model: 'PolicyAllocationRange',
              error: String(error),
              isRetryable: false,
            });
          }
          throw error;
        }
      }

      // If we exhausted retries, throw the last error
      throw lastError;
    },

  /**
   * Create multiple PolicyAllocationRange records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Array of PolicyAllocationRange objects for the new records.
   * @param globalClient - Apollo Client instance.
   * @param options - Optional control flags (e.g., skipDuplicates).
   * @returns The count of created records or null.
   */
  async createMany(props: PolicyAllocationRangeType[], globalClient?: ApolloClientType<NormalizedCacheObject>, options?: { skipDuplicates?: boolean }): Promise<{ count: number } | null> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const CREATE_MANY_POLICYALLOCATIONRANGE = gql`
          mutation createManyPolicyAllocationRange($data: [PolicyAllocationRangeCreateManyInput!]!, $skipDuplicates: Boolean) {
            createManyPolicyAllocationRange(data: $data, skipDuplicates: $skipDuplicates) {
              count
            }
          }`;

        const variables = {
          data: props.map(prop => ({
      policyVersionId: prop.policyVersionId !== undefined ? prop.policyVersionId : undefined,
  assetClass: prop.assetClass !== undefined ? prop.assetClass : undefined,
  minPct: prop.minPct !== undefined ? prop.minPct : undefined,
  targetPct: prop.targetPct !== undefined ? prop.targetPct : undefined,
  maxPct: prop.maxPct !== undefined ? prop.maxPct : undefined,
      })),
          ...(options?.skipDuplicates ? { skipDuplicates: true } : {}),
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: CREATE_MANY_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.createManyPolicyAllocationRange) {
          return response.data.createManyPolicyAllocationRange;
        } else {
          return null;
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check for constraint violations FIRST - these are NEVER retryable
        const isConstraintViolation =
          error.message?.includes('violates check constraint') ||
          error.message?.includes('violates unique constraint') ||
          error.message?.includes('violates foreign key constraint') ||
          error.message?.includes('unique constraint') ||
          error.message?.includes('23514') ||
          error.message?.includes('23505') ||
          error.message?.includes('P2002') ||
          error.message?.includes('P2003');

        if (isConstraintViolation) {
          const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
          logger.warn("Duplicate key in createManyPolicyAllocationRange (expected during overlapping fetches)", {
            operation: 'createManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            constraintName: constraintMatch ? constraintMatch[1] : undefined,
            errorCategory: 'CONSTRAINT_VIOLATION',
            isRetryable: false,
          });
          throw error;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in createManyPolicyAllocationRange, retrying...", {
            operation: 'createManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database createMany operation failed (transient after retries)", {
            operation: 'createManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database createMany operation failed", {
            operation: 'createManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Update a single PolicyAllocationRange record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to update.
   * @param globalClient - Apollo Client instance.
   * @returns The updated PolicyAllocationRange or null.
   */
  async update(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyAllocationRangeType> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const UPDATE_ONE_POLICYALLOCATIONRANGE = gql`
          mutation updateOnePolicyAllocationRange($data: PolicyAllocationRangeUpdateInput!, $where: PolicyAllocationRangeWhereUniqueInput!) {
            updateOnePolicyAllocationRange(data: $data, where: $where) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: {
            id: props.id !== undefined ? props.id : undefined,
      },
          data: {
      id: props.id !== undefined ? {
            set: props.id 
           } : undefined,
  assetClass: props.assetClass !== undefined ? {
            set: props.assetClass 
           } : undefined,
  minPct: props.minPct !== undefined ? {
            set: props.minPct 
           } : undefined,
  targetPct: props.targetPct !== undefined ? {
            set: props.targetPct 
           } : undefined,
  maxPct: props.maxPct !== undefined ? {
            set: props.maxPct 
           } : undefined,
  policyVersion: props.policyVersion ? 
  typeof props.policyVersion === 'object' && Object.keys(props.policyVersion).length === 1 && (Object.keys(props.policyVersion)[0] === 'id' || Object.keys(props.policyVersion)[0] === 'symbol')
? {
  connect: {
    id: props.policyVersion.id
  }
} : { upsert: {
      where: {
        id: props.policyVersion.id !== undefined ? {
            equals: props.policyVersion.id
          } : undefined,
        mandateVersionId: props.policyVersion.mandateVersionId !== undefined ? {
            equals: props.policyVersion.mandateVersionId
          } : undefined,
        officeId: props.policyVersion.officeId !== undefined ? {
            equals: props.policyVersion.officeId
          } : undefined,
      },
      update: {
        id: props.policyVersion.id !== undefined ? {
            set: props.policyVersion.id
          } : undefined,
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives
          } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? {
            set: props.policyVersion.maxDrawdownPct
          } : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? {
            set: props.policyVersion.volTargetPct
          } : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? {
            set: props.policyVersion.liquidityFloorPct
          } : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons
          } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions
          } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? {
            set: props.policyVersion.principalThreshold
          } : undefined,
        currency: props.policyVersion.currency !== undefined ? {
            set: props.policyVersion.currency
          } : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
      create: {
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives 
           } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? props.policyVersion.maxDrawdownPct : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? props.policyVersion.volTargetPct : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? props.policyVersion.liquidityFloorPct : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons 
           } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions 
           } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? props.policyVersion.principalThreshold : undefined,
        currency: props.policyVersion.currency !== undefined ? props.policyVersion.currency : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
    }
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPDATE_ONE_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.updateOnePolicyAllocationRange) {
          return response.data.updateOnePolicyAllocationRange;
        } else {
          return null as unknown as PolicyAllocationRangeType;
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check for constraint violations FIRST - these are NEVER retryable
        const isConstraintViolation =
          error.message?.includes('violates check constraint') ||
          error.message?.includes('violates unique constraint') ||
          error.message?.includes('violates foreign key constraint') ||
          error.message?.includes('unique constraint') ||
          error.message?.includes('23514') ||
          error.message?.includes('23505') ||
          error.message?.includes('P2002') ||
          error.message?.includes('P2003');

        if (isConstraintViolation) {
          const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
          logger.error("Non-retryable constraint violation in updateOnePolicyAllocationRange", {
            operation: 'updateOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            constraintName: constraintMatch ? constraintMatch[1] : undefined,
            errorCategory: 'CONSTRAINT_VIOLATION',
            isRetryable: false,
          });
          throw error;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in updateOnePolicyAllocationRange, retrying...", {
            operation: 'updateOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
            recordId: props.id,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database update operation failed (transient after retries)", {
            operation: 'updateOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database update operation failed", {
            operation: 'updateOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Upsert a single PolicyAllocationRange record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to update.
   * @param globalClient - Apollo Client instance.
   * @returns The updated PolicyAllocationRange or null.
   */
  async upsert(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyAllocationRangeType> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const UPSERT_ONE_POLICYALLOCATIONRANGE = gql`
          mutation upsertOnePolicyAllocationRange($where: PolicyAllocationRangeWhereUniqueInput!, $create: PolicyAllocationRangeCreateInput!, $update: PolicyAllocationRangeUpdateInput!) {
            upsertOnePolicyAllocationRange(where: $where, create: $create, update: $update) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: {
            id: props.id !== undefined ? props.id : undefined,
  policyVersionId: props.policyVersionId !== undefined ? {
    equals: props.policyVersionId 
  } : undefined,
      },
          create: {
        assetClass: props.assetClass !== undefined ? props.assetClass : undefined,
  minPct: props.minPct !== undefined ? props.minPct : undefined,
  targetPct: props.targetPct !== undefined ? props.targetPct : undefined,
  maxPct: props.maxPct !== undefined ? props.maxPct : undefined,
  policyVersion: props.policyVersion ? 
    typeof props.policyVersion === 'object' && Object.keys(props.policyVersion).length === 1 && Object.keys(props.policyVersion)[0] === 'id'
    ? { connect: {
        id: props.policyVersion.id
        }
      }
    : { connectOrCreate: {
      where: {
        id: props.policyVersion.id !== undefined ? props.policyVersion.id : undefined,
        mandateVersionId: props.policyVersion.mandateVersionId !== undefined ? props.policyVersion.mandateVersionId : undefined,
        officeId: props.policyVersion.officeId !== undefined ? {
            equals: props.policyVersion.officeId 
           } : undefined,
      },
      create: {
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives 
           } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? props.policyVersion.maxDrawdownPct : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? props.policyVersion.volTargetPct : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? props.policyVersion.liquidityFloorPct : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons 
           } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions 
           } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? props.policyVersion.principalThreshold : undefined,
        currency: props.policyVersion.currency !== undefined ? props.policyVersion.currency : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
    }
  } : undefined,
      },
          update: {
      assetClass: props.assetClass !== undefined ? {
            set: props.assetClass 
           } : undefined,
  minPct: props.minPct !== undefined ? {
            set: props.minPct 
           } : undefined,
  targetPct: props.targetPct !== undefined ? {
            set: props.targetPct 
           } : undefined,
  maxPct: props.maxPct !== undefined ? {
            set: props.maxPct 
           } : undefined,
  policyVersion: props.policyVersion ? 
  typeof props.policyVersion === 'object' && Object.keys(props.policyVersion).length === 1 && (Object.keys(props.policyVersion)[0] === 'id' || Object.keys(props.policyVersion)[0] === 'symbol')
? {
  connect: {
    id: props.policyVersion.id
  }
} : { upsert: {
      where: {
        id: props.policyVersion.id !== undefined ? {
            equals: props.policyVersion.id
          } : undefined,
        mandateVersionId: props.policyVersion.mandateVersionId !== undefined ? {
            equals: props.policyVersion.mandateVersionId
          } : undefined,
        officeId: props.policyVersion.officeId !== undefined ? {
            equals: props.policyVersion.officeId
          } : undefined,
      },
      update: {
        id: props.policyVersion.id !== undefined ? {
            set: props.policyVersion.id
          } : undefined,
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives
          } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? {
            set: props.policyVersion.maxDrawdownPct
          } : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? {
            set: props.policyVersion.volTargetPct
          } : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? {
            set: props.policyVersion.liquidityFloorPct
          } : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons
          } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions
          } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? {
            set: props.policyVersion.principalThreshold
          } : undefined,
        currency: props.policyVersion.currency !== undefined ? {
            set: props.policyVersion.currency
          } : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
      create: {
        objectives: props.policyVersion.objectives !== undefined ? {
            set: props.policyVersion.objectives 
           } : undefined,
        maxDrawdownPct: props.policyVersion.maxDrawdownPct !== undefined ? props.policyVersion.maxDrawdownPct : undefined,
        volTargetPct: props.policyVersion.volTargetPct !== undefined ? props.policyVersion.volTargetPct : undefined,
        liquidityFloorPct: props.policyVersion.liquidityFloorPct !== undefined ? props.policyVersion.liquidityFloorPct : undefined,
        liquidityHorizons: props.policyVersion.liquidityHorizons !== undefined ? {
            set: props.policyVersion.liquidityHorizons 
           } : undefined,
        exclusions: props.policyVersion.exclusions !== undefined ? {
            set: props.policyVersion.exclusions 
           } : undefined,
        principalThreshold: props.policyVersion.principalThreshold !== undefined ? props.policyVersion.principalThreshold : undefined,
        currency: props.policyVersion.currency !== undefined ? props.policyVersion.currency : undefined,
    mandateVersion: props.policyVersion.mandateVersion && props.policyVersion.mandateVersion.id !== undefined ? { connect: { id: props.policyVersion.mandateVersion.id } } : undefined,
    office: props.policyVersion.office && props.policyVersion.office.id !== undefined ? { connect: { id: props.policyVersion.office.id } } : undefined,
      },
    }
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPSERT_ONE_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.upsertOnePolicyAllocationRange) {
          return response.data.upsertOnePolicyAllocationRange;
        } else {
          return null as unknown as PolicyAllocationRangeType;
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check for constraint violations FIRST - these are NEVER retryable
        const isConstraintViolation =
          error.message?.includes('violates check constraint') ||
          error.message?.includes('violates unique constraint') ||
          error.message?.includes('violates foreign key constraint') ||
          error.message?.includes('unique constraint') ||
          error.message?.includes('23514') ||
          error.message?.includes('23505') ||
          error.message?.includes('P2002') ||
          error.message?.includes('P2003');

        if (isConstraintViolation) {
          const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
          logger.error("Non-retryable constraint violation in upsertOnePolicyAllocationRange", {
            operation: 'upsertOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            constraintName: constraintMatch ? constraintMatch[1] : undefined,
            errorCategory: 'CONSTRAINT_VIOLATION',
            isRetryable: false,
          });
          throw error;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in upsertOnePolicyAllocationRange, retrying...", {
            operation: 'upsertOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
            recordId: props.id,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database upsert operation failed (transient after retries)", {
            operation: 'upsertOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database upsert operation failed", {
            operation: 'upsertOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Update multiple PolicyAllocationRange records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Array of PolicyAllocationRange objects for the updated records.
   * @param globalClient - Apollo Client instance.
   * @returns The count of created records or null.
   */
  async updateMany(props: PolicyAllocationRangeType[], globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<{ count: number } | null> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const UPDATE_MANY_POLICYALLOCATIONRANGE = gql`
          mutation updateManyPolicyAllocationRange($data: [PolicyAllocationRangeCreateManyInput!]!) {
            updateManyPolicyAllocationRange(data: $data) {
              count
            }
          }`;

        const variables = props.map(prop => ({
          where: {
              id: prop.id !== undefined ? prop.id : undefined,

          },
          data: {
              id: prop.id !== undefined ? {
            set: prop.id 
           } : undefined,
  assetClass: prop.assetClass !== undefined ? {
            set: prop.assetClass 
           } : undefined,
  minPct: prop.minPct !== undefined ? {
            set: prop.minPct 
           } : undefined,
  targetPct: prop.targetPct !== undefined ? {
            set: prop.targetPct 
           } : undefined,
  maxPct: prop.maxPct !== undefined ? {
            set: prop.maxPct 
           } : undefined,
  policyVersion: prop.policyVersion ? 
  typeof prop.policyVersion === 'object' && Object.keys(prop.policyVersion).length === 1 && (Object.keys(prop.policyVersion)[0] === 'id' || Object.keys(prop.policyVersion)[0] === 'symbol')
? {
  connect: {
    id: prop.policyVersion.id
  }
} : { upsert: {
      where: {
        id: prop.policyVersion.id !== undefined ? {
            equals: prop.policyVersion.id
          } : undefined,
        mandateVersionId: prop.policyVersion.mandateVersionId !== undefined ? {
            equals: prop.policyVersion.mandateVersionId
          } : undefined,
        officeId: prop.policyVersion.officeId !== undefined ? {
            equals: prop.policyVersion.officeId
          } : undefined,
      },
      update: {
        id: prop.policyVersion.id !== undefined ? {
            set: prop.policyVersion.id
          } : undefined,
        objectives: prop.policyVersion.objectives !== undefined ? {
            set: prop.policyVersion.objectives
          } : undefined,
        maxDrawdownPct: prop.policyVersion.maxDrawdownPct !== undefined ? {
            set: prop.policyVersion.maxDrawdownPct
          } : undefined,
        volTargetPct: prop.policyVersion.volTargetPct !== undefined ? {
            set: prop.policyVersion.volTargetPct
          } : undefined,
        liquidityFloorPct: prop.policyVersion.liquidityFloorPct !== undefined ? {
            set: prop.policyVersion.liquidityFloorPct
          } : undefined,
        liquidityHorizons: prop.policyVersion.liquidityHorizons !== undefined ? {
            set: prop.policyVersion.liquidityHorizons
          } : undefined,
        exclusions: prop.policyVersion.exclusions !== undefined ? {
            set: prop.policyVersion.exclusions
          } : undefined,
        principalThreshold: prop.policyVersion.principalThreshold !== undefined ? {
            set: prop.policyVersion.principalThreshold
          } : undefined,
        currency: prop.policyVersion.currency !== undefined ? {
            set: prop.policyVersion.currency
          } : undefined,
    mandateVersion: prop.policyVersion.mandateVersion && prop.policyVersion.mandateVersion.id !== undefined ? { connect: { id: prop.policyVersion.mandateVersion.id } } : undefined,
    office: prop.policyVersion.office && prop.policyVersion.office.id !== undefined ? { connect: { id: prop.policyVersion.office.id } } : undefined,
      },
      create: {
        objectives: prop.policyVersion.objectives !== undefined ? {
            set: prop.policyVersion.objectives 
           } : undefined,
        maxDrawdownPct: prop.policyVersion.maxDrawdownPct !== undefined ? prop.policyVersion.maxDrawdownPct : undefined,
        volTargetPct: prop.policyVersion.volTargetPct !== undefined ? prop.policyVersion.volTargetPct : undefined,
        liquidityFloorPct: prop.policyVersion.liquidityFloorPct !== undefined ? prop.policyVersion.liquidityFloorPct : undefined,
        liquidityHorizons: prop.policyVersion.liquidityHorizons !== undefined ? {
            set: prop.policyVersion.liquidityHorizons 
           } : undefined,
        exclusions: prop.policyVersion.exclusions !== undefined ? {
            set: prop.policyVersion.exclusions 
           } : undefined,
        principalThreshold: prop.policyVersion.principalThreshold !== undefined ? prop.policyVersion.principalThreshold : undefined,
        currency: prop.policyVersion.currency !== undefined ? prop.policyVersion.currency : undefined,
    mandateVersion: prop.policyVersion.mandateVersion && prop.policyVersion.mandateVersion.id !== undefined ? { connect: { id: prop.policyVersion.mandateVersion.id } } : undefined,
    office: prop.policyVersion.office && prop.policyVersion.office.id !== undefined ? { connect: { id: prop.policyVersion.office.id } } : undefined,
      },
    }
  } : undefined,

          },
        }));

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPDATE_MANY_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.updateManyPolicyAllocationRange) {
          return response.data.updateManyPolicyAllocationRange;
        } else {
          return null;
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check for constraint violations FIRST - these are NEVER retryable
        const isConstraintViolation =
          error.message?.includes('violates check constraint') ||
          error.message?.includes('violates unique constraint') ||
          error.message?.includes('violates foreign key constraint') ||
          error.message?.includes('unique constraint') ||
          error.message?.includes('23514') ||
          error.message?.includes('23505') ||
          error.message?.includes('P2002') ||
          error.message?.includes('P2003');

        if (isConstraintViolation) {
          const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
          logger.error("Non-retryable constraint violation in updateManyPolicyAllocationRange", {
            operation: 'updateManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            constraintName: constraintMatch ? constraintMatch[1] : undefined,
            errorCategory: 'CONSTRAINT_VIOLATION',
            isRetryable: false,
          });
          throw error;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in updateManyPolicyAllocationRange, retrying...", {
            operation: 'updateManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database updateMany operation failed (transient after retries)", {
            operation: 'updateManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database updateMany operation failed", {
            operation: 'updateManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Delete a single PolicyAllocationRange record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to identify the record to delete.
   * @param globalClient - Apollo Client instance.
   * @returns The deleted PolicyAllocationRange or null.
   */
  async delete(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyAllocationRangeType> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const DELETE_ONE_POLICYALLOCATIONRANGE = gql`
          mutation deleteOnePolicyAllocationRange($where: PolicyAllocationRangeWhereUniqueInput!) {
            deleteOnePolicyAllocationRange(where: $where) {
              id
            }
          }`;

        const variables = {
          where: {
            id: props.id ? props.id : undefined,
          }
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: DELETE_ONE_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.deleteOnePolicyAllocationRange) {
          return response.data.deleteOnePolicyAllocationRange;
        } else {
          return null as unknown as PolicyAllocationRangeType;
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check for constraint violations FIRST - these are NEVER retryable
        // (e.g., foreign key constraints preventing deletion)
        const isConstraintViolation =
          error.message?.includes('violates check constraint') ||
          error.message?.includes('violates unique constraint') ||
          error.message?.includes('violates foreign key constraint') ||
          error.message?.includes('unique constraint') ||
          error.message?.includes('23514') ||
          error.message?.includes('23505') ||
          error.message?.includes('23503') ||
          error.message?.includes('P2002') ||
          error.message?.includes('P2003') ||
          error.message?.includes('P2014');

        if (isConstraintViolation) {
          const constraintMatch = error.message?.match(/constraint\s+"([^"]+)"/);
          logger.error("Non-retryable constraint violation in deleteOnePolicyAllocationRange", {
            operation: 'deleteOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            constraintName: constraintMatch ? constraintMatch[1] : undefined,
            errorCategory: 'CONSTRAINT_VIOLATION',
            isRetryable: false,
          });
          throw error;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in deleteOnePolicyAllocationRange, retrying...", {
            operation: 'deleteOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
            recordId: props.id,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database delete operation failed (transient after retries)", {
            operation: 'deleteOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database delete operation failed", {
            operation: 'deleteOnePolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            recordId: props.id,
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Retrieve a single PolicyAllocationRange record by ID.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to identify the record.
   * @param globalClient - Apollo Client instance.
   * @param whereInput - Optional custom where input.
   * @returns The retrieved PolicyAllocationRange or null.
   */
  async get(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>, whereInput?: Record<string, unknown>): Promise<PolicyAllocationRangeType | null> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const GET_POLICYALLOCATIONRANGE = gql`
          query getPolicyAllocationRange($where: PolicyAllocationRangeWhereUniqueInput!) {
            getPolicyAllocationRange(where: $where) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: whereInput ? whereInput : {
            id: props.id !== undefined ? props.id : undefined,
  policyVersionId: props.policyVersionId !== undefined ? {
    equals: props.policyVersionId 
  } : undefined,
},
        };
        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.query({
          query: GET_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        return response.data?.getPolicyAllocationRange ?? null;
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyAllocationRange found') {
          return null;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in getPolicyAllocationRange, retrying...", {
            operation: 'getPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database get operation failed (transient after retries)", {
            operation: 'getPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database get operation failed", {
            operation: 'getPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Retrieve all PolicyAllocationRanges records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param globalClient - Apollo Client instance.
   * @returns An array of PolicyAllocationRange records or null.
   */
  async getAll(globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyAllocationRangeType[] | null> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const GET_ALL_POLICYALLOCATIONRANGE = gql`
          query getAllPolicyAllocationRange {
            policyAllocationRanges {
              ${selectionSet}
            }
          }`;

        const response = await client.query({
          query: GET_ALL_POLICYALLOCATIONRANGE,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        return response.data?.policyAllocationRanges ?? null;
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyAllocationRange found') {
          return null;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in getAllPolicyAllocationRange, retrying...", {
            operation: 'getAllPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database getAll operation failed (transient after retries)", {
            operation: 'getAllPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database getAll operation failed", {
            operation: 'getAllPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  },

  /**
   * Find multiple PolicyAllocationRange records based on conditions.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Conditions to find records.
   * @param globalClient - Apollo Client instance.
   * @param whereInput - Optional custom where input.
   * @returns An array of found PolicyAllocationRange records or null.
   */
  async findMany(props: PolicyAllocationRangeType, globalClient?: ApolloClientType<NormalizedCacheObject>, whereInput?: Record<string, unknown>): Promise<PolicyAllocationRangeType[] | null> {
    // Maximum number of retries for database connection issues
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let lastError: unknown = null;

    // Retry loop to handle potential database connection issues
    while (retryCount < MAX_RETRIES) {
      try {
        const [modules, client] = await Promise.all([
          getApolloModules(),
          globalClient
            ? Promise.resolve(globalClient)
            : getApolloClient()
        ]);

        const { gql, ApolloError } = modules;

        const FIND_MANY_POLICYALLOCATIONRANGE = gql`
          query findManyPolicyAllocationRange($where: PolicyAllocationRangeWhereInput!) {
            policyAllocationRanges(where: $where) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: whereInput ? whereInput : {
      id: props.id !== undefined ? {
    equals: props.id 
  } : undefined,
  policyVersionId: props.policyVersionId !== undefined ? {
    equals: props.policyVersionId 
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        // Validate that we have at least one filter criteria
        // GraphQL requires a non-empty where clause for findMany
        if (!filteredVariables || !filteredVariables.where || Object.keys(filteredVariables.where).length === 0) {
          throw new Error(`findManyPolicyAllocationRange requires at least one filter criterion. Received empty where clause.`);
        }

        const response = await client.query({
          query: FIND_MANY_POLICYALLOCATIONRANGE,
          variables: filteredVariables,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.policyAllocationRanges) {
          return response.data.policyAllocationRanges;
        } else {
          return [] as PolicyAllocationRangeType[];
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyAllocationRange found') {
          return null;
        }

        // Check if this is a database connection error that we should retry.
        // Covers undici/fetch timeouts, Prisma Accelerate transients, connection
        // pool exhaustion, and transient gateway statuses. Must stay consistent
        // with the transient classifier in client.ts (onError link + enqueueOperation).
        const isConnectionError =
          error.message?.includes('Server has closed the connection') ||
          error.message?.includes('Cannot reach database server') ||
          error.message?.includes('Connection timed out') ||
          error.message?.includes('aborted due to timeout') ||
          error.message?.includes('TimeoutError') ||
          error.message?.includes('fetch failed') ||
          error.message?.includes('socket hang up') ||
          error.message?.includes('ECONNRESET') ||
          error.message?.includes('ECONNREFUSED') ||
          error.message?.includes('ETIMEDOUT') ||
          error.message?.includes('Connection pool timeout') ||
          error.message?.includes('P2024') ||
          error.message?.includes('status code 408') ||
          error.message?.includes('status code 502') ||
          error.message?.includes('status code 503') ||
          error.message?.includes('status code 504') ||
          error.message?.includes('Accelerate') || // Prisma Accelerate proxy errors
          (error.networkError && (
            error.networkError.message?.includes('Failed to fetch') ||
            error.networkError.message?.includes('fetch failed') ||
            error.networkError.message?.includes('aborted due to timeout') ||
            error.networkError.message?.includes('TimeoutError')
          ));

        if (isConnectionError && retryCount < MAX_RETRIES - 1) {
          retryCount++;
          const delay = Math.pow(2, retryCount) * 100; // Exponential backoff: 200ms, 400ms, 800ms
          logger.warn("Database connection error in findManyPolicyAllocationRange, retrying...", {
            operation: 'findManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database findMany operation failed (transient after retries)", {
            operation: 'findManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database findMany operation failed", {
            operation: 'findManyPolicyAllocationRange',
            model: 'PolicyAllocationRange',
            error: String(error),
            isRetryable: false,
          });
        }
        throw error;
      }
    }

    // If we exhausted retries, throw the last error
    throw lastError;
  }
};
