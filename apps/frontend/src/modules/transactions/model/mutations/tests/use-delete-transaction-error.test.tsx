import type { PropsWithChildren } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/common/api/api-error";
import { createAppQueryClient } from "@/common/api/app-query";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { ApiRuntimeQueryClientProvider as QueryClientProvider } from "@/common/api/tests/api-runtime-test-provider";
import { deferred } from "@/common/api/tests/deferred";
import { useNotifications } from "@/common/lib/notifications";
import { NotificationsTestRoot } from "@/common/lib/notifications/tests/notifications-test-root";
import { getSessionContext } from "@/modules/user";

import { transactionKeys } from "../../cache/transaction-keys";
import { useDeleteTransaction } from "../use-delete-transaction";

const FAILURE = {
  statusCode: 403,
  message: "Недостаточно прав для удаления операции.",
} as const;
const TRANSACTION_ID = 7;
const clients: ReturnType<typeof createAppQueryClient>[] = [];
let client: ReturnType<typeof createAppQueryClient>;
const globalError = vi.fn();

beforeEach(() => {
  globalError.mockReset();
  client = createAppQueryClient(globalError);
  clients.push(client);
  client.setQueryData(getAuthMeQueryKey(), {
    userId: 1,
    accounts: [{ id: 42, name: "Счёт", initialBalance: 0, isOwner: true }],
  });
});

afterEach(() => {
  cleanup();
  clients.splice(0).forEach((entry) => entry.clear());
  vi.unstubAllGlobals();
});

function wrapper({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={client}>
      <NotificationsTestRoot>{children}</NotificationsTestRoot>
    </QueryClientProvider>
  );
}

describe("transaction delete API error feedback", () => {
  it("invalidates origin reads when the row unmounts while its session remains current", async () => {
    const response = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(() => response.promise);
    vi.stubGlobal("fetch", fetchMock);
    const key = transactionKeys.list(42);
    client.setQueryData(key, []);
    let send: () => Promise<unknown> = () =>
      Promise.reject(new Error("Missing mutation probe"));
    function Probe() {
      const { deleteTransaction } = useDeleteTransaction();
      send = () => deleteTransaction(TRANSACTION_ID);
      return null;
    }
    const view = render(<Probe />, { wrapper });
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = send();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view.rerender(<></>);
    await act(async () => {
      response.resolve(new Response(null, { status: 204 }));
      await done;
    });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(globalError).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "keeps delete success feedback within its captured session (retired=%s)",
    async (retired) => {
      const response = deferred<Response>();
      const fetchMock = vi.fn<typeof fetch>(() => response.promise);
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(
        () => ({
          mutation: useDeleteTransaction(),
          notifications: useNotifications(),
        }),
        { wrapper },
      );
      let done: Promise<unknown> = Promise.resolve();
      act(() => {
        done = result.current.mutation.deleteTransaction(TRANSACTION_ID);
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      if (retired) getSessionContext(client).beginCommand("login");
      await act(async () => {
        response.resolve(new Response(null, { status: 204 }));
        await done;
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.current.notifications.notifications).toEqual(
        retired
          ? []
          : [
              expect.objectContaining({
                type: "success",
                title: "Операция удалена",
              }),
            ],
      );
      expect(globalError).not.toHaveBeenCalled();
    },
  );
  it("routes the server message once to global feedback without a local duplicate or business code", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(FAILURE, { status: FAILURE.statusCode }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(
      () => ({
        mutation: useDeleteTransaction(),
        notifications: useNotifications(),
      }),
      { wrapper },
    );
    let failure: unknown;
    await act(async () => {
      failure = await result.current.mutation
        .deleteTransaction(TRANSACTION_ID)
        .catch((error: unknown) => error);
    });
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject(FAILURE);
    expect(globalError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(result.current.notifications.notifications).toEqual([]);
    expect(result.current.mutation.isError).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/v1/accounts/42/transactions/${TRANSACTION_ID}`,
    );
  });
});
