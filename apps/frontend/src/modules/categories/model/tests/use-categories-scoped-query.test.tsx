import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "@/common/api/api-error";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";

import { categoryKeys } from "../category-keys.ts";
import { useCategories } from "../use-categories.ts";

let runtime: ReturnType<typeof createApiRuntime>;
let queryClient: ReturnType<typeof createApiRuntime>["queryClient"];

const categoryPayload = [
  {
    id: 3,
    accountId: 42,
    type: "expense",
    name: "Продукты",
    iconKey: "groceries",
  },
];

function seedMe(currentAccountId: number) {
  queryClient.setQueryData(getAuthMeQueryKey(), {
    accounts: [
      { id: currentAccountId, name: "Счёт", initialBalance: 0, isOwner: true },
    ],
    userId: 1,
  });
}

function stubFetch(
  authMe: () => Response | Promise<Response>,
  categories: () => Response | Promise<Response> = () =>
    Response.json(categoryPayload),
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/api/v1/auth/me")) return authMe();
      if (url.includes("/api/v1/accounts/42/categories")) {
        return categories();
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls: () => fetchMock.mock.calls.map(([input]) => String(input)),
  };
}

const wrapper = ({ children }: PropsWithChildren) => (
  <ApiRuntimeContext.Provider value={runtime}>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  </ApiRuntimeContext.Provider>
);
let defaultOptions: ReturnType<
  ReturnType<typeof createApiRuntime>["queryClient"]["getDefaultOptions"]
>;

beforeEach(() => {
  runtime = createApiRuntime({
    fetch: (input, init) => globalThis.fetch(input, init),
    notifyError: vi.fn(),
  });
  queryClient = runtime.queryClient;
  defaultOptions = queryClient.getDefaultOptions();
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaultOptions,
    queries: { ...defaultOptions.queries, retry: false },
  });
});
afterEach(() => {
  cleanup();
  runtime.dispose();
  queryClient.clear();
  queryClient.setDefaultOptions(defaultOptions);
  vi.unstubAllGlobals();
});

describe("useCategories me-guard and scoped key", () => {
  it.each([
    { status: 201, body: [{ ...categoryPayload[0], accountId: 99 }] },
    { status: 202, body: { items: [] } },
  ])(
    "rejects invalid $status data before replacing the scoped cache",
    async ({ status, body }) => {
      seedMe(42);
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(categoryPayload))
        .mockImplementation(async () => Response.json(body, { status }));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useCategories({ type: "expense" }), {
        wrapper,
      });
      await waitFor(() => expect(result.current.data).toEqual(categoryPayload));
      await act(async () => {
        await result.current.refetch();
      });
      await waitFor(() =>
        expect(result.current.error).toBeInstanceOf(ApiError),
      );
      expect(result.current.error).toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: status,
      });
      expect(result.current.isError).toBe(true);
      expect(result.current.hasValidData).toBe(true);
      expect(result.current.data).toEqual(categoryPayload);
      expect(
        queryClient.getQueryData(categoryKeys.list(42, { type: "expense" })),
      ).toEqual(categoryPayload);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("does not run the query while me is loading", async () => {
    let release = () => {};
    const { calls } = stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({ accounts: [], userId: 1 }));
        }),
    );
    const { result } = renderHook(() => useCategories({ type: "expense" }), {
      wrapper,
    });
    try {
      await waitFor(() => expect(calls()).toHaveLength(1));
      expect(calls().filter((url) => url.includes("/categories"))).toHaveLength(
        0,
      );
      expect(result.current.isLoading).toBe(false);
      expect(result.current.isFetching).toBe(false);
    } finally {
      await act(async () => release());
    }
  });

  it("fetches exactly once under the scoped list key after me is known", async () => {
    seedMe(42);
    const { calls } = stubFetch(() =>
      Response.json({
        accounts: [{ id: 42, name: "Счёт", initialBalance: 0, isOwner: true }],
        userId: 1,
      }),
    );

    const { result, rerender } = renderHook(
      () => useCategories({ type: "expense" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetching).toBe(false);
    expect(
      queryClient.getQueryData(categoryKeys.list(42, { type: "expense" })),
    ).toEqual(categoryPayload);
    expect(
      queryClient.getQueryState(categoryKeys.list(43, { type: "expense" })),
    ).toBeUndefined();
    expect(
      queryClient.getQueryState(["categoriesList", { type: "expense" }]),
    ).toBeUndefined();

    rerender();
    expect(calls()).toHaveLength(1);
  });

  it("reports the initial active request until its first response", async () => {
    seedMe(42);
    let release = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(Response.json(categoryPayload));
          }),
      ),
    );
    const { result } = renderHook(() => useCategories({ type: "expense" }), {
      wrapper,
    });
    try {
      expect(result.current.isLoading).toBe(true);
      expect(result.current.isFetching).toBe(true);
      expect(result.current.data).toEqual([]);
      await act(async () => release());
      await waitFor(() => expect(result.current.data).toEqual(categoryPayload));
      expect(result.current.isLoading).toBe(false);
      expect(result.current.isFetching).toBe(false);
    } finally {
      release();
    }
  });

  it("retains ready data and exposes refetch while its background GET is held", async () => {
    seedMe(42);
    const key = categoryKeys.list(42, { type: "expense" });
    queryClient.setQueryData(key, categoryPayload);
    let release = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () =>
            resolve(
              Response.json([{ ...categoryPayload[0], name: "Обновлено" }]),
            );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useCategories({ type: "expense" }), {
      wrapper,
    });
    let done: Promise<unknown> = Promise.resolve();
    try {
      act(() => {
        done = result.current.refetch();
      });
      await waitFor(() => expect(result.current.isFetching).toBe(true));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.data).toEqual(categoryPayload);
      await act(async () => {
        release();
        await done;
      });
      await waitFor(() =>
        expect(result.current.data[0]?.name).toBe("Обновлено"),
      );
      expect(result.current.isFetching).toBe(false);
    } finally {
      await act(async () => {
        release();
        await done;
      });
    }
  });

  it("preserves query error state while normalizing missing data", async () => {
    seedMe(42);
    const failure = {
      code: "CATEGORY_DENIED",
      message: "Denied",
      statusCode: 403,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json(failure, { status: 403 }))),
    );
    const { result } = renderHook(() => useCategories({ type: "expense" }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.error).toMatchObject({
      kind: API_ERROR_KIND.http,
      statusCode: 403,
      message: "Не удалось выполнить запрос. Повторите попытку.",
    });
    expect(result.current.data).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetching).toBe(false);
    expect(result.current.refetch).toBeTypeOf("function");
  });

  it("does not fetch categories for an authenticated user without accounts", () => {
    queryClient.setQueryData(getAuthMeQueryKey(), { userId: 1, accounts: [] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useCategories({ type: "expense" }), {
      wrapper,
    });

    expect(result.current.hasAccount).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetching).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["server", "network", "schema"] as const)(
    "keeps valid scoped categories after a background %s failure",
    async (failure) => {
      seedMe(42);
      let fail = false;
      const { calls } = stubFetch(
        () => Response.json({ userId: 1, accounts: [] }),
        () => {
          if (!fail) return Response.json(categoryPayload);
          if (failure === "network")
            return Promise.reject(new TypeError("Network failure"));
          if (failure === "schema") return Response.json({ items: [] });
          return Response.json(
            { statusCode: 500, code: "UNAVAILABLE", message: "Unavailable" },
            { status: 500 },
          );
        },
      );
      const { result } = renderHook(() => useCategories({ type: "expense" }), {
        wrapper,
      });
      await waitFor(() => expect(result.current.data).toEqual(categoryPayload));
      fail = true;

      await act(async () => {
        await result.current.refetch();
      });

      expect(
        queryClient.getQueryState(categoryKeys.list(42, { type: "expense" }))
          ?.status,
      ).toBe("error");
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.hasValidData).toBe(true);
      expect(result.current.data).toEqual(categoryPayload);
      expect(
        queryClient.getQueryData(categoryKeys.list(42, { type: "expense" })),
      ).toEqual(categoryPayload);
      expect(calls()).toHaveLength(2);
    },
  );
});
