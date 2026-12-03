import { useQueryClient } from "@tanstack/react-query";

import { TransactionCreateDTO } from "@/common/api/generate/model";
import {
  transactionsCreate,
  useTransactionsCreate,
} from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { invalidateCategories } from "@/modules/categories";
import { getSessionContext, requireCurrentAccountId } from "@/modules/user";

import {
  invalidateTransactionsCategorySummary,
  invalidateTransactionsList,
  invalidateTransactionSummary,
} from "../cache/transaction-cache.ts";
import { matchesTransactionScope } from "../matches-transaction-scope.ts";

import { recoverInvalidTransactionResponse } from "./recover-invalid-response.ts";

export function useCreateTransaction() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);

  const mutation = useTransactionsCreate({
    mutation: {
      mutationFn: ({ accountId, data }) =>
        transactionsCreate(accountId, data, {
          transport,
          responseRefinement: (response) =>
            matchesTransactionScope(response, accountId),
        }),
      onMutate: () => ({ token: session.captureRead() }),
      onError: (error, variables, context) => {
        if (context?.token && session.isCurrent(context.token)) {
          void recoverInvalidTransactionResponse(
            queryClient,
            error,
            variables.accountId,
          );
        }
      },
      meta: { localFeedback: true },
      // Фоновая инвалидация не должна блокировать следующий ввод.
      onSuccess: (_data, variables) => {
        const accountId = variables.accountId;
        invalidateTransactionsList(queryClient, accountId);
        void invalidateTransactionSummary(queryClient, accountId);
        void invalidateTransactionsCategorySummary(queryClient, accountId);
        void invalidateCategories(queryClient, accountId);
      },
    },
  });

  const createTransaction = (data: TransactionCreateDTO) => {
    const validation = TransactionCreateDTO.safeParse(data);

    if (!validation.success) {
      return Promise.reject(validation.error);
    }

    const { date, description, ...rest } = validation.data;

    return mutation.mutateAsync({
      accountId: requireCurrentAccountId(queryClient),
      data: {
        ...rest,
        ...(!!date && { date }),
        ...(!!description && { description }),
      },
    });
  };

  return {
    createTransaction,
    isLoading: mutation.isPending,
    isError: mutation.isError,
    error: mutation.error,
  };
}
