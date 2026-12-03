import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "@/common/api/api-error";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { deferred } from "@/common/api/tests/deferred";
import { NotificationsProvider } from "@/common/lib/notifications";
import { getCurrentAccountIdSnapshot, switchAccount } from "@/modules/user";

import { transactionKeys } from "../../cache/transaction-keys";
import { useTransactions } from "../../queries/use-transactions";
import { useCreateTransaction } from "../use-create-transaction";
import { useDeleteTransaction } from "../use-delete-transaction";
import { useUpdateTransaction } from "../use-update-transaction";

const operations = {
  create: "create",
  update: "update",
  delete: "delete",
} as const;
const range = {
  from: "2026-10-01T00:00:00.000Z",
  to: "2026-10-31T23:59:59.999Z",
};
const data = {
  amount: 10,
  categoryId: 3,
  type: "expense",
  date: "2026-10-15T09:00:00.000Z",
} as const;
const fetchMock = vi.fn<typeof fetch>();
const notifyError = vi.fn();
let runtime: ReturnType<typeof createApiRuntime>;

function wrapper({ children }: PropsWithChildren) {
  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={runtime.queryClient}>
        <NotificationsProvider>{children}</NotificationsProvider>
      </QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  notifyError.mockReset();
  window.localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  runtime = createApiRuntime({
    fetch: (input, init) => globalThis.fetch(input, init),
    notifyError,
  });
  runtime.queryClient.setQueryData(getAuthMeQueryKey(), {
    userId: 1,
    accounts: [42, 43].map((id) => ({
      id,
      name: String(id),
      initialBalance: 0,
      isOwner: true,
    })),
  });
  switchAccount(runtime.queryClient, 42);
});
afterEach(() => {
  cleanup();
  runtime.dispose();
  runtime.queryClient.clear();
  vi.unstubAllGlobals();
});

describe("invalid successful transaction response", () => {
  it("preserves the original ApiError when read reconciliation itself rejects", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ invalid: true }, { status: 201 }),
    );
    const client = runtime.queryClient;
    const recoveryFailure = new Error("Read reconciliation unavailable");
    vi.spyOn(client, "invalidateQueries").mockRejectedValue(recoveryFailure);
    const { result } = renderHook(useCreateTransaction, { wrapper });
    let caught: unknown;
    await act(async () => {
      await result.current.createTransaction(data).catch((error: unknown) => {
        caught = error;
      });
    });
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: 201,
    });
    expect(caught).not.toBe(recoveryFailure);
    expect(client.getMutationCache().getAll().at(-1)?.state.error).toBe(caught);
    expect(client.invalidateQueries).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });
  for (const operation of Object.values(operations)) {
    it.each([false, true])(
      `${operation} reconciles origin reads once after invalid2xx; account switched=%s`,
      async (switchBeforeResponse) => {
        const client = runtime.queryClient;
        const held = deferred<Response>();
        let reads = 0;
        fetchMock.mockImplementation(async (_input, options) => {
          if (options?.method !== "GET") return held.promise;
          reads += 1;
          return Response.json([]);
        });
        const originKey = transactionKeys.list(42, range);
        const otherKey = transactionKeys.list(43, range);
        const detailKey = transactionKeys.detail(42, 7);
        client.setQueryData(detailKey, { id: 7 });
        client.setQueryData(otherKey, []);
        client.setQueryData(["unrelated"], []);
        const { result } = renderHook(
          () => ({
            query: useTransactions(range),
            create: useCreateTransaction(),
            update: useUpdateTransaction(7, 42, 1),
            remove: useDeleteTransaction(),
          }),
          { wrapper },
        );
        await waitFor(() =>
          expect(result.current.query.hasValidData).toBe(true),
        );
        const baselineReads = reads;
        let failure: unknown;
        let done: Promise<unknown> = Promise.resolve();
        act(() => {
          const mutation =
            operation === operations.create
              ? result.current.create.createTransaction(data)
              : operation === operations.update
                ? result.current.update.updateTransaction(data)
                : result.current.remove.deleteTransaction(7);
          done = mutation.catch((error: unknown) => {
            failure = error;
          });
        });
        await waitFor(() =>
          expect(
            fetchMock.mock.calls.some(
              ([, options]) => options?.method !== "GET",
            ),
          ).toBe(true),
        );
        if (switchBeforeResponse) {
          act(() => switchAccount(client, 43));
          await waitFor(() =>
            expect(getCurrentAccountIdSnapshot(client)).toBe(43),
          );
          client.setQueryData(originKey, []);
          client.setQueryData(detailKey, { id: 7 });
        }
        await act(async () => {
          held.resolve(Response.json({ invalid: true }, { status: 202 }));
          await done;
        });
        expect(failure).toBeInstanceOf(ApiError);
        expect(failure).toMatchObject({
          kind: API_ERROR_KIND.invalidResponse,
          statusCode: 202,
        });
        expect(client.getMutationCache().getAll().at(-1)?.state.error).toBe(
          failure,
        );
        expect(client.getMutationCache().getAll().at(-1)?.state.status).toBe(
          "error",
        );
        expect(
          fetchMock.mock.calls.filter(
            ([, options]) => options?.method !== "GET",
          ),
        ).toHaveLength(1);
        expect(notifyError).toHaveBeenCalledTimes(1);
        expect(client.getQueryState(["unrelated"])?.isInvalidated).toBe(false);
        expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
        if (switchBeforeResponse) {
          expect(client.getQueryState(originKey)?.isInvalidated).toBe(true);
          expect(reads).toBe(baselineReads);
        } else {
          await waitFor(() => expect(reads).toBe(baselineReads + 1));
          expect(client.getQueryData(originKey)).toEqual([]);
        }
        if (operation !== operations.create)
          expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true);
      },
    );
  }
});
