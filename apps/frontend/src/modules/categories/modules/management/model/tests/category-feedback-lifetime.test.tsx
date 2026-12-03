import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND } from "@/common/api/api-error";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { BusinessErrorCodeDTO } from "@/common/api/generate/model";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { deferred } from "@/common/api/tests/deferred";
import { NotificationsProvider } from "@/common/lib/notifications";
import { switchAccount } from "@/modules/user";

import { useCategories } from "../../../../model/use-categories";
import { useCreateCategory } from "../use-create-category";
import { useDeleteCategory } from "../use-delete-category";
import { useUpdateCategory } from "../use-update-category";

const conflictText = "Категория с таким названием уже существует";
const conflict = () =>
  Response.json(
    {
      statusCode: 409,
      code: BusinessErrorCodeDTO.enum.CATEGORY_ALREADY_EXISTS,
      message: "Категория уже существует.",
    },
    { status: 409 },
  );
const fetchMock = vi.fn<typeof fetch>();
const notifyError = vi.fn();
const onCategoryUpdated =
  vi.fn<(scope: { accountId: number; categoryId: number }) => Promise<void>>();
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
  onCategoryUpdated.mockReset();
  onCategoryUpdated.mockResolvedValue(undefined);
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

it("reconciles category deletion after unexpected JSON200 without another DELETE", async () => {
  let reads = 0;
  fetchMock.mockImplementation(async (_input, options) => {
    if (options?.method === "GET") {
      reads += 1;
      return Response.json([]);
    }
    return Response.json({ success: true });
  });
  const { result } = renderHook(
    () => ({ remove: useDeleteCategory(), query: useCategories() }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.query.hasValidData).toBe(true));
  let caught: unknown;
  await act(async () => {
    await result.current.remove.deleteCategory("3").catch((error: unknown) => {
      caught = error;
    });
  });
  expect(caught).toMatchObject({
    kind: API_ERROR_KIND.invalidResponse,
    statusCode: 200,
  });
  await waitFor(() => expect(reads).toBe(2));
  expect(
    fetchMock.mock.calls.filter(([, options]) => options?.method === "DELETE"),
  ).toHaveLength(1);
  expect(notifyError).toHaveBeenCalledTimes(1);
});

for (const operation of ["create", "update"] as const) {
  function useActions() {
    const create = useCreateCategory();
    const update = useUpdateCategory({ onCategoryUpdated });
    return {
      send: (name: string) =>
        operation === "create"
          ? create.createCategory({ name })
          : update.mutateAsync({ categoryId: 3, data: { name } }),
      errorMessage:
        operation === "create" ? create.errorMessage : update.errorMessage,
    };
  }
  describe(`${operation} category local feedback owner`, () => {
    it("accepts only the latest overlapping conflict, with fallback for the older invocation", async () => {
      const first = deferred<Response>();
      const second = deferred<Response>();
      fetchMock
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const { result } = renderHook(useActions, { wrapper });
      let old: Promise<unknown> = Promise.resolve();
      let latest: Promise<unknown> = Promise.resolve();
      act(() => {
        old = result.current.send("Первый").catch((error: unknown) => error);
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      act(() => {
        latest = result.current.send("Второй").catch((error: unknown) => error);
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await act(async () => {
        second.resolve(conflict());
        await latest;
      });
      expect(result.current.errorMessage).toBe(conflictText);
      expect(notifyError).not.toHaveBeenCalled();
      await act(async () => {
        first.resolve(conflict());
        await old;
      });
      expect(result.current.errorMessage).toBe(conflictText);
      expect(notifyError).toHaveBeenCalledTimes(1);
      expect(
        fetchMock.mock.calls.map(([, options]) =>
          JSON.parse(String(options?.body)),
        ),
      ).toEqual([
        {
          name: "Первый",
          ...(operation === "create" && { type: "expense", iconKey: null }),
        },
        {
          name: "Второй",
          ...(operation === "create" && { type: "expense", iconKey: null }),
        },
      ]);
    });

    it.each(["unmount", "account"] as const)(
      "falls back after the local owner becomes stale by %s",
      async (transition) => {
        const response = deferred<Response>();
        fetchMock.mockReturnValue(response.promise);
        const { result, unmount } = renderHook(useActions, { wrapper });
        let done: Promise<unknown> = Promise.resolve();
        act(() => {
          done = result.current
            .send("Поздний")
            .catch((error: unknown) => error);
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        if (transition === "unmount") unmount();
        else act(() => switchAccount(runtime.queryClient, 43));
        await act(async () => {
          response.resolve(conflict());
          await done;
        });
        expect(notifyError).toHaveBeenCalledTimes(1);
        if (transition === "account")
          expect(result.current.errorMessage).toBeUndefined();
      },
    );

    it("reconciles an invalid success once without local conflict acceptance or repeated writes", async () => {
      if (operation === "update")
        onCategoryUpdated.mockRejectedValue(
          new Error("Related read reconciliation failed"),
        );
      let reads = 0;
      fetchMock.mockImplementation(async (_input, options) => {
        if (options?.method === "GET") {
          reads += 1;
          return Response.json([]);
        }
        return Response.json({ invalid: true }, { status: 202 });
      });
      const { result } = renderHook(
        () => ({ actions: useActions(), query: useCategories() }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.query.hasValidData).toBe(true));
      let caught: unknown;
      await act(async () => {
        await result.current.actions
          .send("Не подтверждено")
          .catch((error: unknown) => {
            caught = error;
          });
      });
      expect(caught).toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: 202,
      });
      expect(result.current.actions.errorMessage).toBeUndefined();
      await waitFor(() => expect(reads).toBe(2));
      expect(
        fetchMock.mock.calls.filter(([, options]) => options?.method !== "GET"),
      ).toHaveLength(1);
      expect(notifyError).toHaveBeenCalledTimes(1);
      if (operation === "update")
        expect(onCategoryUpdated).toHaveBeenCalledExactlyOnceWith({
          accountId: 42,
          categoryId: 3,
        });
      else expect(onCategoryUpdated).not.toHaveBeenCalled();
    });
  });
}
