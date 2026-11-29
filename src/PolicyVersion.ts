
  
import { PolicyVersion as PolicyVersionType } from './generated/typegraphql-prisma/models/PolicyVersion';
import { getApolloClient, ApolloClientType, NormalizedCacheObject, getApolloModules } from './client';
import { removeUndefinedProps } from './utils';
import { logger } from './utils/logger';
  
  /**
   * CRUD operations for the PolicyVersion model.
   */

  const selectionSet = `
    
  id
  mandateVersionId
  officeId
  objectives
  maxDrawdownPct
  volTargetPct
  liquidityFloorPct
  liquidityHorizons
  exclusions
  principalThreshold
  currency
  allocationRanges {
    id
    policyVersionId
    assetClass
    minPct
    targetPct
    maxPct
  }
  createdAt

  `;

  export const PolicyVersion = {

    /**
     * Create a new PolicyVersion record.
     * @param props - Properties for the new record.
     * @param client - Apollo Client instance.
     * @returns The created PolicyVersion or null.
     */

    /**
     * Create a new PolicyVersion record.
     * Enhanced with connection resilience against Prisma connection errors.
     * @param props - Properties for the new record.
     * @param globalClient - Apollo Client instance.
     * @returns The created PolicyVersion or null.
     */
    async create(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyVersionType> {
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

          const CREATE_ONE_POLICYVERSION = gql`
              mutation createOnePolicyVersion($data: PolicyVersionCreateInput!) {
                createOnePolicyVersion(data: $data) {
                  ${selectionSet}
                }
              }
           `;

          const variables = {
            data: {
                objectives: props.objectives !== undefined ? {
    set: props.objectives 
  } : undefined,
  maxDrawdownPct: props.maxDrawdownPct !== undefined ? props.maxDrawdownPct : undefined,
  volTargetPct: props.volTargetPct !== undefined ? props.volTargetPct : undefined,
  liquidityFloorPct: props.liquidityFloorPct !== undefined ? props.liquidityFloorPct : undefined,
  liquidityHorizons: props.liquidityHorizons !== undefined ? {
    set: props.liquidityHorizons 
  } : undefined,
  exclusions: props.exclusions !== undefined ? {
    set: props.exclusions 
  } : undefined,
  principalThreshold: props.principalThreshold !== undefined ? props.principalThreshold : undefined,
  currency: props.currency !== undefined ? props.currency : undefined,
  mandateVersion: props.mandateVersion && props.mandateVersion.id !== undefined ? { connect: { id: props.mandateVersion.id } } : undefined,
  office: props.office && props.office.id !== undefined ? { connect: { id: props.office.id } } : undefined,
  allocationRanges: props.allocationRanges ? 
    Array.isArray(props.allocationRanges) && props.allocationRanges.length > 0 &&  props.allocationRanges.every((item: unknown) => typeof item === 'object' && item !== null && 'id' in item && Object.keys(item).length === 1) ? {
      connect:    props.allocationRanges.map((item) => ({
         id: item.id
      }))
 }
 : { connectOrCreate: props.allocationRanges.map((item) => ({
      where: {
        id: item.id !== undefined ? item.id : undefined,
        policyVersionId: item.policyVersionId !== undefined ? {
            equals: item.policyVersionId 
           } : undefined,
      },
      create: {
        assetClass: item.assetClass !== undefined ? item.assetClass : undefined,
        minPct: item.minPct !== undefined ? item.minPct : undefined,
        targetPct: item.targetPct !== undefined ? item.targetPct : undefined,
        maxPct: item.maxPct !== undefined ? item.maxPct : undefined,
      },
    }))
  } : undefined,

            },
          };

          const filteredVariables = removeUndefinedProps(variables);

          const response = await client.mutate({
            mutation: CREATE_ONE_POLICYVERSION,
            variables: filteredVariables,
            // Don't cache mutations, but ensure we're using the freshest context
            fetchPolicy: 'no-cache'
          });

          if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
          if (response && response.data && response.data.createOnePolicyVersion) {
            return response.data.createOnePolicyVersion;
          } else {
            return null as unknown as PolicyVersionType;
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
            logger.error("Non-retryable constraint violation in createOnePolicyVersion", {
              operation: 'createOnePolicyVersion',
              model: 'PolicyVersion',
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
            logger.warn("Database connection error in createOnePolicyVersion, retrying...", {
              operation: 'createOnePolicyVersion',
              model: 'PolicyVersion',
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
              operation: 'createOnePolicyVersion',
              model: 'PolicyVersion',
              error: String(error),
              isRetryable: true,
              transient: true,
              recoveryHint: "Upstream caller should retry on next cycle",
            });
          } else {
            logger.error("Database create operation failed", {
              operation: 'createOnePolicyVersion',
              model: 'PolicyVersion',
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
   * Create multiple PolicyVersion records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Array of PolicyVersion objects for the new records.
   * @param globalClient - Apollo Client instance.
   * @param options - Optional control flags (e.g., skipDuplicates).
   * @returns The count of created records or null.
   */
  async createMany(props: PolicyVersionType[], globalClient?: ApolloClientType<NormalizedCacheObject>, options?: { skipDuplicates?: boolean }): Promise<{ count: number } | null> {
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

        const CREATE_MANY_POLICYVERSION = gql`
          mutation createManyPolicyVersion($data: [PolicyVersionCreateManyInput!]!, $skipDuplicates: Boolean) {
            createManyPolicyVersion(data: $data, skipDuplicates: $skipDuplicates) {
              count
            }
          }`;

        const variables = {
          data: props.map(prop => ({
      mandateVersionId: prop.mandateVersionId !== undefined ? prop.mandateVersionId : undefined,
  officeId: prop.officeId !== undefined ? prop.officeId : undefined,
  objectives: prop.objectives !== undefined ? {
    set: prop.objectives 
  } : undefined,
  maxDrawdownPct: prop.maxDrawdownPct !== undefined ? prop.maxDrawdownPct : undefined,
  volTargetPct: prop.volTargetPct !== undefined ? prop.volTargetPct : undefined,
  liquidityFloorPct: prop.liquidityFloorPct !== undefined ? prop.liquidityFloorPct : undefined,
  liquidityHorizons: prop.liquidityHorizons !== undefined ? {
    set: prop.liquidityHorizons 
  } : undefined,
  exclusions: prop.exclusions !== undefined ? {
    set: prop.exclusions 
  } : undefined,
  principalThreshold: prop.principalThreshold !== undefined ? prop.principalThreshold : undefined,
  currency: prop.currency !== undefined ? prop.currency : undefined,
      })),
          ...(options?.skipDuplicates ? { skipDuplicates: true } : {}),
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: CREATE_MANY_POLICYVERSION,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.createManyPolicyVersion) {
          return response.data.createManyPolicyVersion;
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
          logger.warn("Duplicate key in createManyPolicyVersion (expected during overlapping fetches)", {
            operation: 'createManyPolicyVersion',
            model: 'PolicyVersion',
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
          logger.warn("Database connection error in createManyPolicyVersion, retrying...", {
            operation: 'createManyPolicyVersion',
            model: 'PolicyVersion',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database createMany operation failed (transient after retries)", {
            operation: 'createManyPolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database createMany operation failed", {
            operation: 'createManyPolicyVersion',
            model: 'PolicyVersion',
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
   * Update a single PolicyVersion record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to update.
   * @param globalClient - Apollo Client instance.
   * @returns The updated PolicyVersion or null.
   */
  async update(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyVersionType> {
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

        const UPDATE_ONE_POLICYVERSION = gql`
          mutation updateOnePolicyVersion($data: PolicyVersionUpdateInput!, $where: PolicyVersionWhereUniqueInput!) {
            updateOnePolicyVersion(data: $data, where: $where) {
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
  objectives: props.objectives !== undefined ? {
            set: props.objectives 
           } : undefined,
  maxDrawdownPct: props.maxDrawdownPct !== undefined ? {
            set: props.maxDrawdownPct 
           } : undefined,
  volTargetPct: props.volTargetPct !== undefined ? {
            set: props.volTargetPct 
           } : undefined,
  liquidityFloorPct: props.liquidityFloorPct !== undefined ? {
            set: props.liquidityFloorPct 
           } : undefined,
  liquidityHorizons: props.liquidityHorizons !== undefined ? {
            set: props.liquidityHorizons 
           } : undefined,
  exclusions: props.exclusions !== undefined ? {
            set: props.exclusions 
           } : undefined,
  principalThreshold: props.principalThreshold !== undefined ? {
            set: props.principalThreshold 
           } : undefined,
  currency: props.currency !== undefined ? {
            set: props.currency 
           } : undefined,
  createdAt: props.createdAt !== undefined ? {
            set: props.createdAt 
           } : undefined,
  mandateVersion: props.mandateVersion && props.mandateVersion.id !== undefined ? { connect: { id: props.mandateVersion.id } } : undefined,
  office: props.office && props.office.id !== undefined ? { connect: { id: props.office.id } } : undefined,
  allocationRanges: props.allocationRanges ? 
  Array.isArray(props.allocationRanges) && props.allocationRanges.length > 0 && props.allocationRanges.every((item: unknown) => typeof item === 'object' && item !== null && ('id' in item || 'symbol' in item) && Object.keys(item).length === 1) ? {
  connect: props.allocationRanges.map((item) => ({
    id: item.id
  }))
} : { upsert: props.allocationRanges.map((item) => ({
      where: {
        id: item.id !== undefined ? item.id : undefined,
        policyVersionId: item.policyVersionId !== undefined ? {
            equals: item.policyVersionId
          } : undefined,
      },
      update: {
        id: item.id !== undefined ? {
            set: item.id
          } : undefined,
        assetClass: item.assetClass !== undefined ? {
            set: item.assetClass
          } : undefined,
        minPct: item.minPct !== undefined ? {
            set: item.minPct
          } : undefined,
        targetPct: item.targetPct !== undefined ? {
            set: item.targetPct
          } : undefined,
        maxPct: item.maxPct !== undefined ? {
            set: item.maxPct
          } : undefined,
      },
      create: {
        assetClass: item.assetClass !== undefined ? item.assetClass : undefined,
        minPct: item.minPct !== undefined ? item.minPct : undefined,
        targetPct: item.targetPct !== undefined ? item.targetPct : undefined,
        maxPct: item.maxPct !== undefined ? item.maxPct : undefined,
      },
    }))
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPDATE_ONE_POLICYVERSION,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.updateOnePolicyVersion) {
          return response.data.updateOnePolicyVersion;
        } else {
          return null as unknown as PolicyVersionType;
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
          logger.error("Non-retryable constraint violation in updateOnePolicyVersion", {
            operation: 'updateOnePolicyVersion',
            model: 'PolicyVersion',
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
          logger.warn("Database connection error in updateOnePolicyVersion, retrying...", {
            operation: 'updateOnePolicyVersion',
            model: 'PolicyVersion',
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
            operation: 'updateOnePolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database update operation failed", {
            operation: 'updateOnePolicyVersion',
            model: 'PolicyVersion',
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
   * Upsert a single PolicyVersion record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to update.
   * @param globalClient - Apollo Client instance.
   * @returns The updated PolicyVersion or null.
   */
  async upsert(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyVersionType> {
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

        const UPSERT_ONE_POLICYVERSION = gql`
          mutation upsertOnePolicyVersion($where: PolicyVersionWhereUniqueInput!, $create: PolicyVersionCreateInput!, $update: PolicyVersionUpdateInput!) {
            upsertOnePolicyVersion(where: $where, create: $create, update: $update) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: {
            id: props.id !== undefined ? props.id : undefined,
  mandateVersionId: props.mandateVersionId !== undefined ? props.mandateVersionId : undefined,
  officeId: props.officeId !== undefined ? {
    equals: props.officeId 
  } : undefined,
      },
          create: {
        objectives: props.objectives !== undefined ? {
    set: props.objectives 
  } : undefined,
  maxDrawdownPct: props.maxDrawdownPct !== undefined ? props.maxDrawdownPct : undefined,
  volTargetPct: props.volTargetPct !== undefined ? props.volTargetPct : undefined,
  liquidityFloorPct: props.liquidityFloorPct !== undefined ? props.liquidityFloorPct : undefined,
  liquidityHorizons: props.liquidityHorizons !== undefined ? {
    set: props.liquidityHorizons 
  } : undefined,
  exclusions: props.exclusions !== undefined ? {
    set: props.exclusions 
  } : undefined,
  principalThreshold: props.principalThreshold !== undefined ? props.principalThreshold : undefined,
  currency: props.currency !== undefined ? props.currency : undefined,
  mandateVersion: props.mandateVersion && props.mandateVersion.id !== undefined ? { connect: { id: props.mandateVersion.id } } : undefined,
  office: props.office && props.office.id !== undefined ? { connect: { id: props.office.id } } : undefined,
  allocationRanges: props.allocationRanges ? 
    Array.isArray(props.allocationRanges) && props.allocationRanges.length > 0 &&  props.allocationRanges.every((item: unknown) => typeof item === 'object' && item !== null && 'id' in item && Object.keys(item).length === 1) ? {
      connect:    props.allocationRanges.map((item) => ({
         id: item.id
      }))
 }
 : { connectOrCreate: props.allocationRanges.map((item) => ({
      where: {
        id: item.id !== undefined ? item.id : undefined,
        policyVersionId: item.policyVersionId !== undefined ? {
            equals: item.policyVersionId 
           } : undefined,
      },
      create: {
        assetClass: item.assetClass !== undefined ? item.assetClass : undefined,
        minPct: item.minPct !== undefined ? item.minPct : undefined,
        targetPct: item.targetPct !== undefined ? item.targetPct : undefined,
        maxPct: item.maxPct !== undefined ? item.maxPct : undefined,
      },
    }))
  } : undefined,
      },
          update: {
      objectives: props.objectives !== undefined ? {
            set: props.objectives 
           } : undefined,
  maxDrawdownPct: props.maxDrawdownPct !== undefined ? {
            set: props.maxDrawdownPct 
           } : undefined,
  volTargetPct: props.volTargetPct !== undefined ? {
            set: props.volTargetPct 
           } : undefined,
  liquidityFloorPct: props.liquidityFloorPct !== undefined ? {
            set: props.liquidityFloorPct 
           } : undefined,
  liquidityHorizons: props.liquidityHorizons !== undefined ? {
            set: props.liquidityHorizons 
           } : undefined,
  exclusions: props.exclusions !== undefined ? {
            set: props.exclusions 
           } : undefined,
  principalThreshold: props.principalThreshold !== undefined ? {
            set: props.principalThreshold 
           } : undefined,
  currency: props.currency !== undefined ? {
            set: props.currency 
           } : undefined,
  mandateVersion: props.mandateVersion && props.mandateVersion.id !== undefined ? { connect: { id: props.mandateVersion.id } } : undefined,
  office: props.office && props.office.id !== undefined ? { connect: { id: props.office.id } } : undefined,
  allocationRanges: props.allocationRanges ? 
  Array.isArray(props.allocationRanges) && props.allocationRanges.length > 0 && props.allocationRanges.every((item: unknown) => typeof item === 'object' && item !== null && ('id' in item || 'symbol' in item) && Object.keys(item).length === 1) ? {
  connect: props.allocationRanges.map((item) => ({
    id: item.id
  }))
} : { upsert: props.allocationRanges.map((item) => ({
      where: {
        id: item.id !== undefined ? item.id : undefined,
        policyVersionId: item.policyVersionId !== undefined ? {
            equals: item.policyVersionId
          } : undefined,
      },
      update: {
        id: item.id !== undefined ? {
            set: item.id
          } : undefined,
        assetClass: item.assetClass !== undefined ? {
            set: item.assetClass
          } : undefined,
        minPct: item.minPct !== undefined ? {
            set: item.minPct
          } : undefined,
        targetPct: item.targetPct !== undefined ? {
            set: item.targetPct
          } : undefined,
        maxPct: item.maxPct !== undefined ? {
            set: item.maxPct
          } : undefined,
      },
      create: {
        assetClass: item.assetClass !== undefined ? item.assetClass : undefined,
        minPct: item.minPct !== undefined ? item.minPct : undefined,
        targetPct: item.targetPct !== undefined ? item.targetPct : undefined,
        maxPct: item.maxPct !== undefined ? item.maxPct : undefined,
      },
    }))
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPSERT_ONE_POLICYVERSION,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.upsertOnePolicyVersion) {
          return response.data.upsertOnePolicyVersion;
        } else {
          return null as unknown as PolicyVersionType;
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
          logger.error("Non-retryable constraint violation in upsertOnePolicyVersion", {
            operation: 'upsertOnePolicyVersion',
            model: 'PolicyVersion',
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
          logger.warn("Database connection error in upsertOnePolicyVersion, retrying...", {
            operation: 'upsertOnePolicyVersion',
            model: 'PolicyVersion',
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
            operation: 'upsertOnePolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database upsert operation failed", {
            operation: 'upsertOnePolicyVersion',
            model: 'PolicyVersion',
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
   * Update multiple PolicyVersion records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Array of PolicyVersion objects for the updated records.
   * @param globalClient - Apollo Client instance.
   * @returns The count of created records or null.
   */
  async updateMany(props: PolicyVersionType[], globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<{ count: number } | null> {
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

        const UPDATE_MANY_POLICYVERSION = gql`
          mutation updateManyPolicyVersion($data: [PolicyVersionCreateManyInput!]!) {
            updateManyPolicyVersion(data: $data) {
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
  objectives: prop.objectives !== undefined ? {
            set: prop.objectives 
           } : undefined,
  maxDrawdownPct: prop.maxDrawdownPct !== undefined ? {
            set: prop.maxDrawdownPct 
           } : undefined,
  volTargetPct: prop.volTargetPct !== undefined ? {
            set: prop.volTargetPct 
           } : undefined,
  liquidityFloorPct: prop.liquidityFloorPct !== undefined ? {
            set: prop.liquidityFloorPct 
           } : undefined,
  liquidityHorizons: prop.liquidityHorizons !== undefined ? {
            set: prop.liquidityHorizons 
           } : undefined,
  exclusions: prop.exclusions !== undefined ? {
            set: prop.exclusions 
           } : undefined,
  principalThreshold: prop.principalThreshold !== undefined ? {
            set: prop.principalThreshold 
           } : undefined,
  currency: prop.currency !== undefined ? {
            set: prop.currency 
           } : undefined,
  createdAt: prop.createdAt !== undefined ? {
            set: prop.createdAt 
           } : undefined,
  mandateVersion: prop.mandateVersion && prop.mandateVersion.id !== undefined ? { connect: { id: prop.mandateVersion.id } } : undefined,
  office: prop.office && prop.office.id !== undefined ? { connect: { id: prop.office.id } } : undefined,
  allocationRanges: prop.allocationRanges ? 
  Array.isArray(prop.allocationRanges) && prop.allocationRanges.length > 0 && prop.allocationRanges.every((item: unknown) => typeof item === 'object' && item !== null && ('id' in item || 'symbol' in item) && Object.keys(item).length === 1) ? {
  connect: prop.allocationRanges.map((item) => ({
    id: item.id
  }))
} : { upsert: prop.allocationRanges.map((item) => ({
      where: {
        id: item.id !== undefined ? item.id : undefined,
        policyVersionId: item.policyVersionId !== undefined ? {
            equals: item.policyVersionId
          } : undefined,
      },
      update: {
        id: item.id !== undefined ? {
            set: item.id
          } : undefined,
        assetClass: item.assetClass !== undefined ? {
            set: item.assetClass
          } : undefined,
        minPct: item.minPct !== undefined ? {
            set: item.minPct
          } : undefined,
        targetPct: item.targetPct !== undefined ? {
            set: item.targetPct
          } : undefined,
        maxPct: item.maxPct !== undefined ? {
            set: item.maxPct
          } : undefined,
      },
      create: {
        assetClass: item.assetClass !== undefined ? item.assetClass : undefined,
        minPct: item.minPct !== undefined ? item.minPct : undefined,
        targetPct: item.targetPct !== undefined ? item.targetPct : undefined,
        maxPct: item.maxPct !== undefined ? item.maxPct : undefined,
      },
    }))
  } : undefined,

          },
        }));

        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.mutate({
          mutation: UPDATE_MANY_POLICYVERSION,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.updateManyPolicyVersion) {
          return response.data.updateManyPolicyVersion;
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
          logger.error("Non-retryable constraint violation in updateManyPolicyVersion", {
            operation: 'updateManyPolicyVersion',
            model: 'PolicyVersion',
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
          logger.warn("Database connection error in updateManyPolicyVersion, retrying...", {
            operation: 'updateManyPolicyVersion',
            model: 'PolicyVersion',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database updateMany operation failed (transient after retries)", {
            operation: 'updateManyPolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database updateMany operation failed", {
            operation: 'updateManyPolicyVersion',
            model: 'PolicyVersion',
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
   * Delete a single PolicyVersion record.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to identify the record to delete.
   * @param globalClient - Apollo Client instance.
   * @returns The deleted PolicyVersion or null.
   */
  async delete(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyVersionType> {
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

        const DELETE_ONE_POLICYVERSION = gql`
          mutation deleteOnePolicyVersion($where: PolicyVersionWhereUniqueInput!) {
            deleteOnePolicyVersion(where: $where) {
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
          mutation: DELETE_ONE_POLICYVERSION,
          variables: filteredVariables,
          // Don't cache mutations, but ensure we're using the freshest context
          fetchPolicy: 'no-cache'
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.deleteOnePolicyVersion) {
          return response.data.deleteOnePolicyVersion;
        } else {
          return null as unknown as PolicyVersionType;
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
          logger.error("Non-retryable constraint violation in deleteOnePolicyVersion", {
            operation: 'deleteOnePolicyVersion',
            model: 'PolicyVersion',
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
          logger.warn("Database connection error in deleteOnePolicyVersion, retrying...", {
            operation: 'deleteOnePolicyVersion',
            model: 'PolicyVersion',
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
            operation: 'deleteOnePolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            recordId: props.id,
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database delete operation failed", {
            operation: 'deleteOnePolicyVersion',
            model: 'PolicyVersion',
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
   * Retrieve a single PolicyVersion record by ID.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Properties to identify the record.
   * @param globalClient - Apollo Client instance.
   * @param whereInput - Optional custom where input.
   * @returns The retrieved PolicyVersion or null.
   */
  async get(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>, whereInput?: Record<string, unknown>): Promise<PolicyVersionType | null> {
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

        const GET_POLICYVERSION = gql`
          query getPolicyVersion($where: PolicyVersionWhereUniqueInput!) {
            getPolicyVersion(where: $where) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: whereInput ? whereInput : {
            id: props.id !== undefined ? props.id : undefined,
  mandateVersionId: props.mandateVersionId !== undefined ? props.mandateVersionId : undefined,
  officeId: props.officeId !== undefined ? {
    equals: props.officeId 
  } : undefined,
},
        };
        const filteredVariables = removeUndefinedProps(variables);

        const response = await client.query({
          query: GET_POLICYVERSION,
          variables: filteredVariables,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        return response.data?.getPolicyVersion ?? null;
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyVersion found') {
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
          logger.warn("Database connection error in getPolicyVersion, retrying...", {
            operation: 'getPolicyVersion',
            model: 'PolicyVersion',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database get operation failed (transient after retries)", {
            operation: 'getPolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database get operation failed", {
            operation: 'getPolicyVersion',
            model: 'PolicyVersion',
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
   * Retrieve all PolicyVersions records.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param globalClient - Apollo Client instance.
   * @returns An array of PolicyVersion records or null.
   */
  async getAll(globalClient?: ApolloClientType<NormalizedCacheObject>): Promise<PolicyVersionType[] | null> {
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

        const GET_ALL_POLICYVERSION = gql`
          query getAllPolicyVersion {
            policyVersions {
              ${selectionSet}
            }
          }`;

        const response = await client.query({
          query: GET_ALL_POLICYVERSION,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        return response.data?.policyVersions ?? null;
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyVersion found') {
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
          logger.warn("Database connection error in getAllPolicyVersion, retrying...", {
            operation: 'getAllPolicyVersion',
            model: 'PolicyVersion',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database getAll operation failed (transient after retries)", {
            operation: 'getAllPolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database getAll operation failed", {
            operation: 'getAllPolicyVersion',
            model: 'PolicyVersion',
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
   * Find multiple PolicyVersion records based on conditions.
   * Enhanced with connection resilience against Prisma connection errors.
   * @param props - Conditions to find records.
   * @param globalClient - Apollo Client instance.
   * @param whereInput - Optional custom where input.
   * @returns An array of found PolicyVersion records or null.
   */
  async findMany(props: PolicyVersionType, globalClient?: ApolloClientType<NormalizedCacheObject>, whereInput?: Record<string, unknown>): Promise<PolicyVersionType[] | null> {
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

        const FIND_MANY_POLICYVERSION = gql`
          query findManyPolicyVersion($where: PolicyVersionWhereInput!) {
            policyVersions(where: $where) {
              ${selectionSet}
            }
          }`;

        const variables = {
          where: whereInput ? whereInput : {
      id: props.id !== undefined ? {
    equals: props.id 
  } : undefined,
  mandateVersionId: props.mandateVersionId !== undefined ? {
    equals: props.mandateVersionId 
  } : undefined,
  officeId: props.officeId !== undefined ? {
    equals: props.officeId 
  } : undefined,
      },
        };

        const filteredVariables = removeUndefinedProps(variables);

        // Validate that we have at least one filter criteria
        // GraphQL requires a non-empty where clause for findMany
        if (!filteredVariables || !filteredVariables.where || Object.keys(filteredVariables.where).length === 0) {
          throw new Error(`findManyPolicyVersion requires at least one filter criterion. Received empty where clause.`);
        }

        const response = await client.query({
          query: FIND_MANY_POLICYVERSION,
          variables: filteredVariables,
          fetchPolicy: 'network-only', // Force network request to avoid stale cache
        });

        if (response.errors && response.errors.length > 0) throw new Error(response.errors[0].message);
        if (response && response.data && response.data.policyVersions) {
          return response.data.policyVersions;
        } else {
          return [] as PolicyVersionType[];
        }
      } catch (caughtError: unknown) {
        const error = caughtError as Error & { networkError?: { message?: string } };
        lastError = error;

        // Check if this is a "No record found" error - this is an expected condition, not a failure
        if (error.message === 'No PolicyVersion found') {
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
          logger.warn("Database connection error in findManyPolicyVersion, retrying...", {
            operation: 'findManyPolicyVersion',
            model: 'PolicyVersion',
            attempt: retryCount,
            maxRetries: MAX_RETRIES,
          });
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        // Log structured error details and rethrow (transient -> WARN).
        if (isConnectionError) {
          logger.warn("Database findMany operation failed (transient after retries)", {
            operation: 'findManyPolicyVersion',
            model: 'PolicyVersion',
            error: String(error),
            isRetryable: true,
            transient: true,
            recoveryHint: "Upstream caller should retry on next cycle",
          });
        } else {
          logger.error("Database findMany operation failed", {
            operation: 'findManyPolicyVersion',
            model: 'PolicyVersion',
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
