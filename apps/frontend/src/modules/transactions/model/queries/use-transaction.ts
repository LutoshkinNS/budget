import { API_OPERATION_TRANSACTIONS_GET } from "@/common/api/api-observation.ts";
import { useApiRuntime } from "@/common/api/api-runtime-context.tsx";
import { useTransactionsGet } from "@/common/api/generate/transactions/transactions.gen.ts";
import { TransactionsGetResponse } from "@/common/api/generate/transactions/transactions.zod.gen.ts";
import { useCurrentAccountId } from "@/modules/user";

import { transactionKeys } from "../cache/transaction-keys.ts";
import { requestTransactionDetail } from "../endpoints/transaction-detail-endpoint.ts";

export function useTransaction(transactionId: number) {
  const { transport } = useApiRuntime();
  const accountId = useCurrentAccountId();
  const isValidTransactionId =
    Number.isInteger(transactionId) &&
    Number.isFinite(transactionId) &&
    transactionId > 0;
  const hasAccount = accountId !== undefined;
  const query = useTransactionsGet(
    accountId ?? 1,
    isValidTransactionId ? transactionId : 1,
    {
      query: {
        ...(accountId !== undefined &&
          isValidTransactionId && {
            queryKey: transactionKeys.detail(accountId, transactionId),
          }),
        enabled: hasAccount && isValidTransactionId,
        meta: { operation: API_OPERATION_TRANSACTIONS_GET },
        queryFn: async ({ signal }) => {
          if (accountId === undefined || !isValidTransactionId) {
            throw new Error("Transaction query is disabled");
          }

          const data = await requestTransactionDetail(
            transport,
            accountId,
            transactionId,
            signal,
          );

          return { ...data, description: data.description ?? null };
        },
      },
    },
  );

  const validation = TransactionsGetResponse.safeParse(query.data);
  const hasValidData =
    hasAccount &&
    isValidTransactionId &&
    query.data !== undefined &&
    validation.success &&
    validation.data.id === transactionId &&
    validation.data.accountId === accountId;
  const hasInvalidData = query.data !== undefined && !hasValidData;
  const unavailableStatusCode =
    query.error !== null &&
    typeof query.error === "object" &&
    "statusCode" in query.error
      ? query.error.statusCode
      : undefined;

  return {
    ...query,
    data:
      hasValidData && validation.success
        ? {
            ...validation.data,
            description: validation.data.description ?? null,
          }
        : undefined,
    hasAccount,
    hasValidData,
    isLoading: hasAccount && isValidTransactionId && query.isLoading,
    isFetching: hasAccount && isValidTransactionId && query.isFetching,
    isError:
      hasAccount && isValidTransactionId && (query.isError || hasInvalidData),
    isForbidden: query.isError && unavailableStatusCode === 403,
    isNotFound: query.isError && unavailableStatusCode === 404,
    isValidTransactionId,
  };
}
