import type { QueryClient } from "@tanstack/react-query";

import { API_ERROR_KIND, isApiError } from "@/common/api/api-error.ts";
import { invalidateCategories } from "@/modules/categories";

import {
  invalidateTransaction,
  invalidateTransactionsCategorySummary,
  invalidateTransactionsList,
  invalidateTransactionSummary,
} from "../cache/transaction-cache.ts";

export async function recoverInvalidTransactionResponse(
  queryClient: QueryClient,
  error: unknown,
  accountId: number,
  transactionId?: number,
): Promise<void> {
  if (!isApiError(error) || error.kind !== API_ERROR_KIND.invalidResponse) return;

  try {
    await Promise.all([
      invalidateTransactionsList(queryClient, accountId),
      invalidateTransactionSummary(queryClient, accountId),
      invalidateTransactionsCategorySummary(queryClient, accountId),
      invalidateCategories(queryClient, accountId),
      ...(transactionId === undefined
        ? []
        : [invalidateTransaction(queryClient, accountId, transactionId)]),
    ]);
  } catch {
    console.warn("Invalid transaction response recovery failed");
  }
}
