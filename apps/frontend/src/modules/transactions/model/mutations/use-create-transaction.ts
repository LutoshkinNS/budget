import { useQueryClient } from "@tanstack/react-query";
import z from "zod";

import { TransactionCreateDTO } from "@/common/api/generate/model";
import {
  transactionsCreate,
  useTransactionsCreate,
} from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useNotifications } from "@/common/lib/notifications";
import { invalidateCategories } from "@/modules/categories";
import { requireCurrentAccountId } from "@/modules/user";

import {
  invalidateTransactionsCategorySummary,
  invalidateTransactionsList,
  invalidateTransactionSummary,
} from "../cache/transaction-cache.ts";
import { matchesTransactionScope } from "../matches-transaction-scope.ts";

export function useCreateTransaction() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const { addNotification } = useNotifications();

  const mutation = useTransactionsCreate({
    mutation: {
      mutationFn: ({ accountId, data }) =>
        transactionsCreate(accountId, data, {
          transport,
          responseRefinement: (response) =>
            matchesTransactionScope(response, accountId),
        }),
      onError: () => {},
      // Обратная связь мутации локальна форме create, общий overlay исключён.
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
      addNotification({
        id: "createTransactionValidation",
        title: "Некорректные данные",
        message: z.prettifyError(validation.error),
      });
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
