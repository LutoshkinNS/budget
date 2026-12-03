import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAppQueryClient } from "@/common/api/app-query";
import { getAccountsListQueryKey } from "@/common/api/generate/accounts/accounts.gen.ts";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import type { AccountDTO } from "@/common/api/generate/model";
import { ApiRuntimeQueryClientProvider as QueryClientProvider } from "@/common/api/tests/api-runtime-test-provider";

import { useUpdateAccount } from "../use-update-account.ts";

let queryClient: ReturnType<typeof createAppQueryClient>;

vi.mock("@/common/lib/notifications", () => ({
  useNotifications: () => ({ notifications: [], addNotification: vi.fn() }),
}));

const mocks = vi.hoisted(() => ({
  update: vi.fn<() => Promise<AccountDTO>>(),
  invalidateTransactionSummary: vi.fn(),
}));
// Тест использует публичную границу, не связываясь с ключами transactions.
vi.mock("@/modules/transactions", () => ({
  invalidateTransactionSummary: mocks.invalidateTransactionSummary,
}));

vi.mock(
  "@/common/api/generate/accounts/accounts.gen.ts",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/common/api/generate/accounts/accounts.gen.ts")
      >();
    return {
      ...actual,
      useAccountsUpdate: (options: {
        mutation: {
          onMutate?: (variables: {
            accountId: number;
            data: unknown;
          }) => unknown;
          onSuccess?: (
            data: unknown,
            variables: { accountId: number; data: unknown },
            context: unknown,
          ) => Promise<unknown> | unknown;
        };
      }) => ({
        mutate: async (variables: { accountId: number; data: unknown }) => {
          const context = await options.mutation.onMutate?.(variables);
          const result = await mocks.update();
          await options.mutation.onSuccess?.(result, variables, context);
          return result;
        },
        mutateAsync: async (variables: {
          accountId: number;
          data: unknown;
        }) => {
          const context = await options.mutation.onMutate?.(variables);
          const result = await mocks.update();
          await options.mutation.onSuccess?.(result, variables, context);
          return result;
        },
      }),
    };
  },
);

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  queryClient = createAppQueryClient(() => {});
  queryClient.clear();
  mocks.update.mockResolvedValue({
    id: 43,
    name: "Новый",
    initialBalance: 0,
    ownerId: 1,
    createdAt: "2026-10-15T09:18:27.000Z",
  });
  mocks.invalidateTransactionSummary.mockReset();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("useUpdateAccount invalidation scope", () => {
  it("invalidates the transactions summary of the target account via the public command, plus user-scope keys", async () => {
    queryClient.setQueryData(getAccountsListQueryKey(), []);
    queryClient.setQueryData(getAuthMeQueryKey(), {
      accounts: [],
      currentAccountId: 42,
      userId: 1,
    });
    queryClient.setQueryData(["unrelated"], []);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(useUpdateAccount, { wrapper });
    const done: { promise?: Promise<unknown> } = {};
    act(() => {
      done.promise = result.current.mutateAsync({
        accountId: 43,
        data: { name: "Новый" },
      });
    });
    await act(async () => {
      await done.promise;
    });

    expect(mocks.invalidateTransactionSummary).toHaveBeenCalledWith(
      queryClient,
      43,
    );

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: getAccountsListQueryKey(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: getAuthMeQueryKey(),
    });
    expect(queryClient.getQueryState(["unrelated"])?.isInvalidated).toBe(false);
  });
});
