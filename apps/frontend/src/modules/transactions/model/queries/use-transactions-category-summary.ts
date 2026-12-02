import type { TransactionsCategorySummaryParams } from "@/common/api/generate/model";
import { useTransactionsCategorySummary } from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useCurrentAccountId } from "@/modules/user";

import { transactionKeys } from "../cache/transaction-keys.ts";

import { useAccountScopedQuery } from "./account-scoped-query.ts";

export function useTransactionsCategorySummaryQuery(
  params: TransactionsCategorySummaryParams,
) {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  const scoped = useAccountScopedQuery((id) =>
    transactionKeys.categorySummary(id, params),
  );
  return useTransactionsCategorySummary(accountId ?? 1, params, {
    query: {
      ...scoped,
    },
    request: {
      transport,
      precondition: () => accountId != null,
    },
  });
}
