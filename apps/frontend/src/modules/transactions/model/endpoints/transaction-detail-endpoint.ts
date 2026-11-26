import { API_OPERATION_TRANSACTIONS_GET } from "@/common/api/api-observation.ts";
import type { ApiTransport } from "@/common/api/api-runtime.ts";
import { getTransactionsGetUrl } from "@/common/api/generate/transactions/transactions.gen.ts";
import { TransactionsGetResponse } from "@/common/api/generate/transactions/transactions.zod.gen.ts";

export function requestTransactionDetail(
  transport: ApiTransport,
  accountId: number,
  transactionId: number,
  signal: AbortSignal,
) {
  const schema = TransactionsGetResponse.refine(
    (transaction) =>
      transaction.id === transactionId && transaction.accountId === accountId,
  );

  return transport.requestValidated(
    getTransactionsGetUrl(accountId, transactionId),
    {
      method: "GET",
      operation: API_OPERATION_TRANSACTIONS_GET,
      signal,
    },
    schema,
  );
}
