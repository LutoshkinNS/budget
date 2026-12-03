import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "@/common/api/api-error";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { getSessionContext } from "@/modules/user";

import { transactionKeys } from "../../cache/transaction-keys.ts";
import { useTransaction } from "../use-transaction.ts";
import { useTransactionSummary } from "../use-transaction-summary.ts";
import { useTransactions } from "../use-transactions.ts";
import { useTransactionsCategorySummaryQuery } from "../use-transactions-category-summary.ts";

let runtime: ReturnType<typeof createApiRuntime>;
let queryClient: ReturnType<typeof createApiRuntime>["queryClient"];

vi.mock("@/common/lib/notifications", () => ({
  useNotifications: () => ({ notifications: [], addNotification: vi.fn() }),
}));

const RANGE = {
  from: "2026-10-01T00:00:00.000Z",
  to: "2026-10-02T00:00:00.000Z",
};
const LIST_FILTERS = { ...RANGE, categoryId: 3, type: "expense" } as const;
const CREATED_STATUS = 201;
const OTHER_ACCOUNT_ID = 43;
const ME_42 = {
  accounts: [{ id: 42, name: "Счёт", initialBalance: 0, isOwner: true }],
  userId: 1,
};
const LIST_URL =
  "/api/v1/accounts/42/transactions?from=2026-10-01T00%3A00%3A00.000Z&to=2026-10-02T00%3A00%3A00.000Z";
const SUMMARY_URL =
  "/api/v1/accounts/42/transactions/summary?from=2026-10-01T00%3A00%3A00.000Z&to=2026-10-02T00%3A00%3A00.000Z";

const transactionsPayload = [
  {
    id: 101,
    accountId: 42,
    amount: 10,
    categoryId: 3,
    userId: 1,
    type: "expense",
    date: "2026-10-01T09:00:00.000Z",
  },
];
const summaryPayload = {
  initialBalance: 0,
  incomeTotal: 0,
  expenseTotal: 10,
  periodBalance: -10,
  totalBalance: 90,
};
const categorySummaryPayload = {
  totalAmount: 100,
  previousTotalAmount: 80,
  changePercent: 25,
  transactionCount: 4,
  categories: [],
};

function seedMe(currentAccountId: number) {
  const session = getSessionContext(queryClient);
  const token = session.captureRead();
  if (token === null) throw new Error("Fixture session is pending");
  session.apply(token, { type: "me-valid", actorId: 1 });
  queryClient.setQueryData(getAuthMeQueryKey(), {
    accounts: [
      { id: currentAccountId, name: "Счёт", initialBalance: 0, isOwner: true },
    ],
    userId: 1,
  });
}

function stubFetch(handlers: {
  authMe: () => Response | Promise<Response>;
  list?: () => Response | Promise<Response>;
  categorySummary?: () => Response | Promise<Response>;
}) {
  const fetchMock = vi.fn(
    async (
      input: RequestInfo | URL,
      _init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input);
      if (url.includes("/api/v1/auth/me")) return handlers.authMe();
      if (url.includes("/api/v1/accounts/42/transactions/category-summary")) {
        return (
          handlers.categorySummary?.() ?? Response.json(categorySummaryPayload)
        );
      }
      if (url.includes("/api/v1/accounts/42/transactions/summary")) {
        return Response.json(summaryPayload);
      }
      if (url.includes("/api/v1/accounts/42/transactions/")) {
        return Response.json({
          ...transactionsPayload[0],
          id: Number(url.split("/").pop()),
        });
      }
      if (url.includes("/api/v1/accounts/42/transactions")) {
        return handlers.list?.() ?? Response.json(transactionsPayload);
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    calls: (prefix: string) =>
      fetchMock.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url.includes(prefix)),
  };
}

const wrapper = ({ children }: PropsWithChildren) => (
  <ApiRuntimeContext.Provider value={runtime}>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  </ApiRuntimeContext.Provider>
);

beforeEach(() => {
  runtime = createApiRuntime({
    fetch: (input, init) => globalThis.fetch(input, init),
    notifyError: vi.fn(),
  });
  queryClient = runtime.queryClient;
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  runtime.dispose();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("useTransactions / useTransactionSummary me-guard", () => {
  it("does not run list or summary queries while me is loading", async () => {
    const { calls } = stubFetch({
      authMe: () => new Promise<Response>(() => {}),
    });

    const { result } = renderHook(
      () => ({
        list: useTransactions(RANGE),
        summary: useTransactionSummary(RANGE),
      }),
      { wrapper },
    );

    await waitFor(() => expect(calls("/api/v1/auth/me")).toHaveLength(1));
    expect(result.current.list.isLoading).toBe(false);
    expect(result.current.summary.isLoading).toBe(false);
    expect(calls("/api/v1/accounts/42/transactions")).toHaveLength(0);
  });

  it("runs list and summary exactly once under scoped keys after me is known", async () => {
    seedMe(42);
    const { calls, fetchMock } = stubFetch({
      authMe: () => Response.json(ME_42),
    });

    const { result, rerender } = renderHook(
      () => ({
        list: useTransactions(RANGE),
        summary: useTransactionSummary(RANGE),
      }),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current.list.transactions).toHaveLength(1),
    );
    await waitFor(() =>
      expect(result.current.summary.data?.totalBalance).toBe(90),
    );

    expect(
      queryClient.getQueryData(transactionKeys.list(42, RANGE)),
    ).toStrictEqual(transactionsPayload);
    expect(result.current.list.transactions[0]?.description).toBeNull();
    expect(
      queryClient.getQueryData(
        transactionKeys.summary(42, { from: RANGE.from, to: RANGE.to }),
      ),
    ).toEqual(summaryPayload);
    expect(
      queryClient.getQueryState(["transactionsList", RANGE]),
    ).toBeUndefined();

    rerender();
    expect(calls(LIST_URL)).toHaveLength(1);
    expect(calls(SUMMARY_URL)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("re-mounting a fresh query does not issue an extra GET (staleTime)", async () => {
    seedMe(42);
    const { calls } = stubFetch({ authMe: () => Response.json(ME_42) });

    const first = renderHook(() => useTransactions(RANGE), { wrapper });
    await waitFor(() =>
      expect(first.result.current.transactions).toHaveLength(1),
    );
    first.unmount();

    const second = renderHook(() => useTransactions(RANGE), { wrapper });
    await waitFor(() =>
      expect(second.result.current.transactions).toHaveLength(1),
    );
    expect(calls(LIST_URL)).toHaveLength(1);
    second.unmount();
  });

  it("caches an empty list for the requested filters and forwards its signal", async () => {
    seedMe(42);
    const { fetchMock } = stubFetch({
      authMe: () => Response.json(ME_42),
      list: () => Response.json([]),
    });
    const { result } = renderHook(() => useTransactions(LIST_FILTERS), {
      wrapper,
    });

    await waitFor(() => expect(result.current.hasValidData).toBe(true));
    expect(
      queryClient.getQueryData(transactionKeys.list(42, LIST_FILTERS)),
    ).toEqual([]);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/accounts/42/transactions?"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const listCall = fetchMock.mock.calls.find(([input]) =>
      String(input).startsWith(LIST_URL),
    );
    if (!listCall) throw new Error("Missing transactions list request");
    const url = new URL(String(listCall[0]), "http://localhost");
    expect(url.searchParams.get("categoryId")).toBe(
      String(LIST_FILTERS.categoryId),
    );
    expect(url.searchParams.get("type")).toBe(LIST_FILTERS.type);
  });

  it.each([
    { name: "does not match the response schema", body: { items: [] } },
    {
      name: "belongs to a different account",
      body: transactionsPayload.map((row) => ({
        ...row,
        accountId: OTHER_ACCOUNT_ID,
      })),
    },
  ])("keeps cached operations when the response $name", async ({ body }) => {
    seedMe(42);
    let validResponse = true;
    const { calls } = stubFetch({
      authMe: () => Response.json(ME_42),
      list: () =>
        validResponse
          ? Response.json(transactionsPayload)
          : Response.json(body, { status: CREATED_STATUS }),
    });
    const { result } = renderHook(() => useTransactions(RANGE), { wrapper });
    await waitFor(() => expect(result.current.transactions).toHaveLength(1));

    validResponse = false;
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isLoading).toBe(false);
    expect.soft(result.current.hasValidData).toBe(true);
    expect.soft(result.current.transactions).toMatchObject(transactionsPayload);
    expect.soft(result.current.groups).toHaveLength(1);
    expect
      .soft(queryClient.getQueryData(transactionKeys.list(42, RANGE)))
      .toEqual(transactionsPayload);
    const error = queryClient.getQueryState(
      transactionKeys.list(42, RANGE),
    )?.error;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: CREATED_STATUS,
    });
    expect(calls(LIST_URL)).toHaveLength(2);
  });
});

describe("useTransactionsCategorySummaryQuery me-guard and scoped key", () => {
  const CATEGORY_SUMMARY_PARAMS = {
    from: "2026-10-01",
    to: "2026-10-02",
    compareFrom: "2026-09-01",
    compareTo: "2026-09-02",
    type: "expense",
  } as const;

  it("fetches under the scoped category-summary key after me is known", async () => {
    seedMe(42);
    stubFetch({ authMe: () => Response.json(ME_42) });

    const { result } = renderHook(
      () => useTransactionsCategorySummaryQuery(CATEGORY_SUMMARY_PARAMS),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(
      queryClient.getQueryData(
        transactionKeys.categorySummary(42, CATEGORY_SUMMARY_PARAMS),
      ),
    ).toBeDefined();
    expect(
      queryClient.getQueryState(
        transactionKeys.categorySummary(43, CATEGORY_SUMMARY_PARAMS),
      ),
    ).toBeUndefined();
    expect(
      queryClient.getQueryState([
        "transactionsCategorySummary",
        CATEGORY_SUMMARY_PARAMS,
      ]),
    ).toBeUndefined();
  });

  it("rejects an invalid background summary before replacing valid cache", async () => {
    seedMe(42);
    let validResponse = true;
    stubFetch({
      authMe: () => Response.json(ME_42),
      categorySummary: () =>
        Response.json(
          validResponse ? categorySummaryPayload : { categories: [] },
        ),
    });
    const { result } = renderHook(
      () => {
        const query = useTransactionsCategorySummaryQuery(
          CATEGORY_SUMMARY_PARAMS,
        );
        return {
          data: query.data,
          isError: query.isError,
          error: query.error,
          refetch: query.refetch,
        };
      },
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.data).toEqual(categorySummaryPayload),
    );

    validResponse = false;
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: 200,
    });
    expect(result.current.data).toEqual(categorySummaryPayload);
    expect(
      queryClient.getQueryData(
        transactionKeys.categorySummary(42, CATEGORY_SUMMARY_PARAMS),
      ),
    ).toEqual(categorySummaryPayload);
  });
});

describe("useTransaction (detail) me-guard and scoped key", () => {
  it("fetches the detail under the account subtree key", async () => {
    seedMe(42);
    stubFetch({ authMe: () => Response.json(ME_42) });

    const { result } = renderHook(() => useTransaction(5), { wrapper });

    await waitFor(() => expect(result.current.data?.id).toBe(5));
    expect(
      queryClient.getQueryData(transactionKeys.detail(42, 5)),
    ).toMatchObject({ id: 5, accountId: 42 });
    expect(queryClient.getQueryState(["transactionsGet", 5])).toBeUndefined();
    expect(
      queryClient.getQueryState(transactionKeys.detail(43, 5)),
    ).toBeUndefined();
  });

  it("stays disabled for an invalid transaction id even with a known account (AND)", async () => {
    seedMe(42);
    const { calls } = stubFetch({ authMe: () => Response.json(ME_42) });

    const zeroId = renderHook(() => useTransaction(0), { wrapper });
    const fractionalId = renderHook(() => useTransaction(1.5), { wrapper });

    await waitFor(() => expect(calls("/api/v1/auth/me")).toHaveLength(0));
    expect(zeroId.result.current.isValidTransactionId).toBe(false);
    expect(zeroId.result.current.fetchStatus).toBe("idle");
    expect(fractionalId.result.current.isValidTransactionId).toBe(false);
    expect(fractionalId.result.current.fetchStatus).toBe("idle");
    expect(calls("/api/v1/accounts/42/transactions")).toHaveLength(0);
  });
});
