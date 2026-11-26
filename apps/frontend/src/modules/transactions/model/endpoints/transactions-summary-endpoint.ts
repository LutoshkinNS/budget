import { API_OPERATION_TRANSACTIONS_SUMMARY } from "@/common/api/api-observation.ts";
import type { ApiTransport } from "@/common/api/api-runtime.ts";
import type { TransactionsSummaryParams } from "@/common/api/generate/model";
import { getTransactionsSummaryUrl } from "@/common/api/generate/transactions/transactions.gen.ts";
import { TransactionsSummaryResponse } from "@/common/api/generate/transactions/transactions.zod.gen.ts";

export function requestTransactionSummary(
  transport: ApiTransport,
  accountId: number,
  params: TransactionsSummaryParams,
  signal: AbortSignal,
) {
  return transport.requestValidated(
    getTransactionsSummaryUrl(accountId, params),
    {
      method: "GET",
      operation: API_OPERATION_TRANSACTIONS_SUMMARY,
      signal,
    },
    TransactionsSummaryResponse,
  );
}
