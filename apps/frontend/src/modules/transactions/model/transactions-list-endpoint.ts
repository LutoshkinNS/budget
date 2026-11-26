import { API_OPERATION_TRANSACTIONS_LIST } from "@/common/api/api-observation.ts";
import type { ApiTransport } from "@/common/api/api-runtime.ts";
import type { TransactionsListParams } from "@/common/api/generate/model";
import { getTransactionsListUrl } from "@/common/api/generate/transactions/transactions.gen.ts";
import { TransactionsListResponse } from "@/common/api/generate/transactions/transactions.zod.gen.ts";

export function requestTransactionsList(
  transport: ApiTransport,
  accountId: number,
  params: TransactionsListParams,
  signal: AbortSignal,
) {
  const schema = TransactionsListResponse.refine((rows) =>
    rows.every((row) => row.accountId === accountId),
  );

  return transport.requestValidated(
    getTransactionsListUrl(accountId, params),
    {
      method: "GET",
      operation: API_OPERATION_TRANSACTIONS_LIST,
      signal,
    },
    schema,
  );
}
