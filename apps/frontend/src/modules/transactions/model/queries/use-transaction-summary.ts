import type { TransactionsSummaryParams } from "@/common/api/generate/model";
import { TransactionSummaryDTO } from "@/common/api/generate/model";
import { useTransactionsSummary } from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useCurrentAccountId } from "@/modules/user";

import { transactionKeys } from "../cache/transaction-keys.ts";

import { useAccountScopedQuery } from "./account-scoped-query.ts";
import {
  getDefaultTransactionDateRange,
  type TransactionDateRange,
} from "./use-transactions.ts";

function toSummaryParams(
  range: TransactionDateRange,
): TransactionsSummaryParams {
  return {
    from: range.from,
    to: range.to,
  };
}

export function useTransactionsSummaryQuery(params: TransactionsSummaryParams) {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  const scoped = useAccountScopedQuery((id) =>
    transactionKeys.summary(id, params),
  );
  return useTransactionsSummary(accountId ?? 1, params, {
    query: {
      ...scoped,
    },
    request: {
      transport,
      precondition: () => accountId != null,
    },
  });
}

export function useTransactionSummary(
  range: TransactionDateRange = getDefaultTransactionDateRange(),
) {
  const accountId = useCurrentAccountId();
  const params = toSummaryParams(range);
  const query = useTransactionsSummaryQuery(params);
  const { data, isError, isLoading } = query;

  const validation = TransactionSummaryDTO.safeParse(data);

  const hasValidData = data !== undefined && validation.success;
  const hasInvalidData = data !== undefined && !validation.success;

  return {
    data: hasValidData ? validation.data : undefined,
    refetch: query.refetch,
    hasAccount: accountId != null,
    hasValidData,
    isFetching: query.isFetching,
    isLoading: accountId != null && isLoading,
    isError: isError || hasInvalidData,
  };
}
