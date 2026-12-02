import { z } from "zod";

import type { TransactionsListParams } from "@/common/api/generate/model";
import { TransactionDTO } from "@/common/api/generate/model";
import { useTransactionsList } from "@/common/api/generate/transactions/transactions.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useCurrentAccountId } from "@/modules/user";

import { transactionKeys } from "../cache/transaction-keys.ts";

import { useAccountScopedQuery } from "./account-scoped-query.ts";

export type TransactionType = NonNullable<TransactionsListParams["type"]>;
export type TransactionDateRange = TransactionsListParams;

export type TransactionDayGroup = {
  label: string;
  isoDate: string;
  total: number;
  transactions: TransactionDTO[];
};

type ParsedTransaction = TransactionDTO;

function isTransactionListForAccount(
  response: unknown,
  accountId: number | null | undefined,
): boolean {
  if (accountId == null || !Array.isArray(response)) return false;

  return response.every(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      "accountId" in row &&
      row.accountId === accountId,
  );
}

function preserveOptionalDescriptions(
  transactions: TransactionDTO[],
): TransactionDTO[] {
  return transactions.map((transaction) => {
    const { description, ...fields } = transaction;
    return description === undefined ? fields : { ...fields, description };
  });
}

function normalizeTransaction(transaction: ParsedTransaction): TransactionDTO {
  return {
    ...transaction,
    description: transaction.description ?? null,
  };
}

function toIsoDate(dateStr: string): string {
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getDayLabel(isoDate: string): string {
  const today = toIsoDate(new Date().toISOString());
  const yesterday = toIsoDate(new Date(Date.now() - 86400000).toISOString());
  if (isoDate === today) return "сегодня";
  if (isoDate === yesterday) return "вчера";
  const [year, month, day] = isoDate.split("-");
  return `${day}.${month}.${year}`;
}

export function getDefaultTransactionDateRange(): TransactionDateRange {
  const now = new Date();
  return {
    from: new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).toISOString(),
    to: new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    ).toISOString(),
  };
}

function groupByDay(transactions: TransactionDTO[]): TransactionDayGroup[] {
  const map = new Map<string, TransactionDTO[]>();
  for (const transaction of transactions) {
    const key = toIsoDate(transaction.date);
    const group = map.get(key) ?? [];
    group.push(transaction);
    map.set(key, group);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([isoDate, items]) => ({
      isoDate,
      label: getDayLabel(isoDate),
      total: items.reduce((sum, e) => sum + e.amount, 0),
      transactions: items,
    }));
}

export function useTransactionsListQuery(
  params: TransactionsListParams,
  extraEnabled = true,
) {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  const scoped = useAccountScopedQuery(
    (id) => transactionKeys.list(id, params),
    extraEnabled,
  );
  return useTransactionsList(accountId ?? 1, params, {
    query: {
      ...scoped,
      select: preserveOptionalDescriptions,
    },
    request: {
      transport,
      precondition: () => accountId != null,
      responseRefinement: (response) =>
        isTransactionListForAccount(response, accountId),
    },
  });
}

export function useTransactions(
  range: TransactionDateRange = getDefaultTransactionDateRange(),
) {
  const accountId = useCurrentAccountId();
  const query = useTransactionsListQuery(range);
  const { data, isError, isLoading } = query;

  const validation = z.array(TransactionDTO).safeParse(data);
  const transactions =
    validation.success && data ? validation.data.map(normalizeTransaction) : [];
  const groups = groupByDay(transactions);
  const hasInvalidData = data !== undefined && !validation.success;

  return {
    groups,
    transactions,
    refetch: query.refetch,
    hasAccount: accountId != null,
    hasValidData: data !== undefined && validation.success,
    isLoading: accountId != null && isLoading,
    isError: isError || hasInvalidData,
  };
}
