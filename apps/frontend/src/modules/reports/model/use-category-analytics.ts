import { z } from "zod";

import type {
  TransactionsCategorySummaryParams,
  TransactionsListParams,
} from "@/common/api/generate/model";
import {
  CategorySummaryDTO,
  TransactionDTO,
} from "@/common/api/generate/model";
import {
  useTransactionsCategorySummaryQuery,
  useTransactionsListQuery,
} from "@/modules/transactions";
import { useCurrentAccountId } from "@/modules/user";

import type { ReportsPeriodRanges } from "./period.ts";

export type ReportsCategorySummary = z.infer<typeof CategorySummaryDTO>;
export type ReportsCategory = ReportsCategorySummary["categories"][number];
export type ReportsCategoryTransaction = TransactionDTO;
export type ReportsTransactionType = NonNullable<
  TransactionsCategorySummaryParams["type"]
>;
type ReportsCategoryTransactionsParams = Pick<
  TransactionsListParams,
  "from" | "to"
> & {
  categoryId: NonNullable<TransactionsListParams["categoryId"]> | null;
  type: ReportsTransactionType;
};

const transactionsListSchema = z.array(TransactionDTO);

function normalizeTransaction(transaction: TransactionDTO): TransactionDTO {
  return {
    ...transaction,
    description: transaction.description ?? null,
  };
}

function toCategorySummaryParams(
  ranges: ReportsPeriodRanges,
  type: ReportsTransactionType,
): TransactionsCategorySummaryParams {
  return {
    from: ranges.current.from,
    to: ranges.current.to,
    compareFrom: ranges.compare.from,
    compareTo: ranges.compare.to,
    type,
  };
}

function toCategoryTransactionsParams({
  categoryId,
  from,
  to,
  type,
}: ReportsCategoryTransactionsParams): TransactionsListParams {
  return categoryId === null
    ? { from, to, type }
    : { from, to, type, categoryId };
}

export function useReportsCategorySummary(
  ranges: ReportsPeriodRanges,
  type: ReportsTransactionType,
) {
  const accountId = useCurrentAccountId();
  const params = toCategorySummaryParams(ranges, type);
  const query = useTransactionsCategorySummaryQuery(params);
  const { data } = query;
  const validation = CategorySummaryDTO.safeParse(data);
  const hasAccount = accountId !== undefined;
  const hasValidData = hasAccount && data !== undefined && validation.success;
  const hasInvalidData =
    hasAccount && data !== undefined && !validation.success;

  return {
    summary: hasValidData && validation.success ? validation.data : undefined,
    hasAccount,
    hasValidData,
    isLoading: hasAccount && query.isLoading,
    isFetching: hasAccount && query.isFetching,
    isError: hasAccount && (query.isError || hasInvalidData),
    refetch: query.refetch,
  };
}

export function useReportsCategoryTransactions({
  categoryId,
  from,
  to,
  type,
}: ReportsCategoryTransactionsParams) {
  const accountId = useCurrentAccountId();
  const params = toCategoryTransactionsParams({ categoryId, from, to, type });
  const query = useTransactionsListQuery(params, categoryId !== null);
  const { data } = query;
  const validation = transactionsListSchema.safeParse(data);
  const hasAccount = accountId !== undefined;
  const isEnabled = hasAccount && categoryId !== null;
  const hasValidData = isEnabled && data !== undefined && validation.success;
  const hasInvalidData = isEnabled && data !== undefined && !validation.success;

  return {
    transactions:
      hasValidData && validation.success
        ? validation.data.map(normalizeTransaction)
        : [],
    hasAccount,
    hasValidData,
    isLoading: isEnabled && query.isLoading,
    isFetching: isEnabled && query.isFetching,
    isError: isEnabled && (query.isError || hasInvalidData),
    refetch: query.refetch,
  };
}
