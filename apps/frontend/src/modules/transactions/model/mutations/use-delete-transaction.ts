import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useTransactionsDelete } from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useNotifications } from "@/common/lib/notifications";
import { invalidateCategories } from "@/modules/categories";
import {
  getCurrentAccountIdSnapshot,
  getSessionContext,
  requireCurrentAccountId,
} from "@/modules/user";

import {
  invalidateTransaction,
  invalidateTransactionsCategorySummary,
  invalidateTransactionsList,
  invalidateTransactionSummary,
} from "../cache/transaction-cache.ts";

import { recoverInvalidTransactionResponse } from "./recover-invalid-response.ts";

export function useDeleteTransaction() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const { addNotification } = useNotifications();
  const session = getSessionContext(queryClient);
  const isMounted = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const mutation = useTransactionsDelete({
    request: { transport },
    mutation: {
      onMutate: () => ({ token: session.captureRead() }),
      onError: (error, variables, context) => {
        if (context?.token && session.isCurrent(context.token)) {
          void recoverInvalidTransactionResponse(
            queryClient,
            error,
            variables.accountId,
            variables.transactionId,
          );
        }
      },
      // Обратная связь мутации локальна строке, общий overlay исключён.
      meta: { localFeedback: true },
      // Поздний ответ инвалидирует кэш счёта из variables вызова.
      onSuccess: async (_data, variables, context) => {
        if (
          !context?.token ||
          !session.isCurrent(context.token)
        ) {
          return;
        }
        const accountId = variables.accountId;
        await Promise.all([
          invalidateTransactionsList(queryClient, accountId),
          invalidateTransactionSummary(queryClient, accountId),
          invalidateTransactionsCategorySummary(queryClient, accountId),
          invalidateTransaction(
            queryClient,
            accountId,
            variables.transactionId,
          ),
          invalidateCategories(queryClient, accountId),
        ]);
        if (
          !session.isCurrent(context.token) ||
          !isMounted.current ||
          getCurrentAccountIdSnapshot(queryClient) !== accountId
        ) {
          return;
        }
        addNotification({
          id: `deleteTransactionSuccess-${variables.transactionId}-${Date.now()}`,
          type: "success",
          title: "Операция удалена",
        });
      },
    },
  });

  const deleteTransaction = (transactionId: number) => {
    return mutation.mutateAsync({
      accountId: requireCurrentAccountId(queryClient),
      transactionId,
    });
  };

  return {
    deleteTransaction,
    isLoading: mutation.isPending,
    // Ожидание известно для конкретной строки: другие действия остаются доступны.
    pendingTransactionId:
      mutation.isPending && mutation.variables
        ? mutation.variables.transactionId
        : null,
    isError: mutation.isError,
    error: mutation.error,
  };
}
