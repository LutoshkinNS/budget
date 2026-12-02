import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createAppQueryClient } from "@/common/api/app-query";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { ApiRuntimeQueryClientProvider as QueryClientProvider } from "@/common/api/tests/api-runtime-test-provider";
import { transactionKeys } from "@/modules/transactions/model/cache/transaction-keys";

import { useCreateTransaction } from "../use-create-transaction.ts";

let queryClient: ReturnType<typeof createAppQueryClient>;

vi.mock("@/common/lib/notifications", () => ({
  useNotifications: () => ({ notifications: [], addNotification: vi.fn() }),
}));

// Каждый ответ инвалидирует счёт своего вызова из variables.
const RANGE = { from: "2026-10-01", to: "2026-10-02" };
const DATA = { type: "expense", amount: 10, categoryId: 3 } as const;
const me = (currentAccountId: number) => ({
  accounts: [
    { id: currentAccountId, name: "Счёт", initialBalance: 0, isOwner: true },
  ],
  userId: 1,
});

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  queryClient = createAppQueryClient(() => {});
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("keeps each concurrent mutation's original account scope", async () => {
  const pending: Array<() => void> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          const url = new URL(String(input), "http://localhost");
          const accountId = Number(url.pathname.split("/")[4]);
          pending.push(() =>
            resolve(
              Response.json({
                id: 1,
                accountId,
                amount: DATA.amount,
                categoryId: DATA.categoryId,
                userId: 1,
                type: DATA.type,
                date: "2026-10-01T00:00:00.000Z",
              }),
            ),
          );
        }),
    ),
  );
  queryClient.setQueryData(getAuthMeQueryKey(), me(42));
  queryClient.setQueryData(transactionKeys.list(42, RANGE), []);
  queryClient.setQueryData(transactionKeys.list(43, RANGE), []);
  const { result } = renderHook(useCreateTransaction, { wrapper });
  const first: { promise?: Promise<unknown> } = {};
  const second: { promise?: Promise<unknown> } = {};
  act(() => {
    first.promise = result.current.createTransaction(DATA);
  });
  await waitFor(() => expect(pending).toHaveLength(1));
  act(() => {
    queryClient.setQueryData(getAuthMeQueryKey(), me(43));
  });
  act(() => {
    second.promise = result.current.createTransaction(DATA);
  });
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => {
    pending[0]?.();
    await first.promise;
  });
  const firstAccountInvalidated = queryClient.getQueryState(
    transactionKeys.list(42, RANGE),
  )?.isInvalidated;
  const secondAccountInvalidated = queryClient.getQueryState(
    transactionKeys.list(43, RANGE),
  )?.isInvalidated;
  await act(async () => {
    pending[1]?.();
    await second.promise;
  });
  expect({ firstAccountInvalidated, secondAccountInvalidated }).toEqual({
    firstAccountInvalidated: true,
    secondAccountInvalidated: false,
  });
});
