import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { API_ERROR_FEEDBACK, API_ERROR_KIND, ApiError } from "../api-error";
import { createApiTransport } from "../api-transport";
import { CategoryDTO } from "../generate/model";
import { createApiRuntime } from "../runtime/api-runtime";

import { deferred } from "./deferred";

const categoriesListResponseSchema = z.array(CategoryDTO);

const failure = {
  message: "Некорректные параметры запроса.",
  statusCode: 400,
};
const categories = [
  { id: 3, accountId: 42, type: "expense", name: "Продукты", iconKey: null },
];
const runtimes: ReturnType<typeof createApiRuntime>[] = [];
const METHOD = "GET";

afterEach(() => {
  runtimes.splice(0).forEach((runtime) => runtime.dispose());
  vi.unstubAllGlobals();
});

describe("API error pilot runtime", () => {
  it.each([
    { status: 400, body: "pilot-private-malformed" },
    {
      status: 400,
      body: { ...failure, statusCode: 409, message: "pilot-private-mismatch" },
    },
    {
      status: 500,
      body: { ...failure, statusCode: 500, message: "pilot-private-technical" },
    },
  ])(
    "keeps HTTP$status authoritative and hides an untrusted body",
    async ({ status, body }) => {
      const runtime = createApiRuntime({
        fetch: vi.fn<typeof fetch>(async () => Response.json(body, { status })),
        notifyError: vi.fn(),
      });
      runtimes.push(runtime);
      const request = runtime.transport.requestValidated(
        "/api/v1/accounts/42/categories",
        { method: METHOD },
        categoriesListResponseSchema,
      );
      await expect(request).rejects.toBeInstanceOf(ApiError);
      await expect(request).rejects.toMatchObject({
        kind: API_ERROR_KIND.http,
        statusCode: status,
        message: "Не удалось выполнить запрос. Повторите попытку.",
      });
    },
  );

  it("rejects invalid JSON201 before replacing cached data and reports the real status", async () => {
    const notifyError = vi.fn();
    const runtime = createApiRuntime({
      fetch: vi.fn<typeof fetch>(
        async () => new Response("pilot-private-invalid-json", { status: 201 }),
      ),
      notifyError,
    });
    runtimes.push(runtime);
    const queryKey = ["invalid-json"];
    runtime.queryClient.setQueryData(queryKey, categories);
    await runtime.queryClient.invalidateQueries({
      queryKey,
      refetchType: "none",
    });
    const request = runtime.queryClient.fetchQuery({
      queryKey,
      queryFn: () =>
        runtime.transport.requestValidated(
          "/api/v1/accounts/42/categories",
          { method: METHOD },
          categoriesListResponseSchema,
        ),
    });
    await expect(request).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: 201,
    });
    expect(runtime.queryClient.getQueryData(queryKey)).toEqual(categories);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "preserves retry counts and only notifies a terminal failure (recovers=%s)",
    async (recovers) => {
      const notifyError = vi.fn();
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ statusCode: 500 }, { status: 500 }),
        )
        .mockImplementation(async () =>
          recovers
            ? Response.json(categories)
            : Response.json({ statusCode: 500 }, { status: 500 }),
        );
      const runtime = createApiRuntime({
        fetch: fetchMock,
        notifyError,
      });
      runtimes.push(runtime);
      const queryKey = ["retry-counts"];
      runtime.queryClient.setQueryData(queryKey, categories);
      await runtime.queryClient.invalidateQueries({
        queryKey,
        refetchType: "none",
      });
      const request = runtime.queryClient.fetchQuery({
        queryKey,
        retryDelay: 0,
        queryFn: () =>
          runtime.transport.requestValidated(
            "/api/v1/accounts/42/categories",
            { method: METHOD },
            categoriesListResponseSchema,
          ),
      });
      if (recovers) await expect(request).resolves.toEqual(categories);
      else await expect(request).rejects.toMatchObject({ statusCode: 500 });
      expect(fetchMock).toHaveBeenCalledTimes(recovers ? 2 : 4);
      expect(notifyError).toHaveBeenCalledTimes(recovers ? 0 : 1);
    },
  );

  it("silences a disposed pending runtime without leaking feedback or cache into the next root", async () => {
    const response = deferred<Response>();
    const notifyA = vi.fn();
    const notifyB = vi.fn();
    const fetchA = vi.fn<typeof fetch>(() => response.promise);
    const a = createApiRuntime({
      fetch: fetchA,
      notifyError: notifyA,
    });
    const b = createApiRuntime({
      fetch: vi.fn<typeof fetch>(async () => Response.json(categories)),
      notifyError: notifyB,
    });
    runtimes.push(a, b);
    const pending = a.transport
      .requestValidated(
        "/api/v1/accounts/43/categories",
        { method: METHOD },
        categoriesListResponseSchema,
      )
      .catch((error: unknown) => error);
    await waitFor(() => expect(fetchA).toHaveBeenCalledTimes(1));
    a.dispose();
    const queryKey = ["root-isolation"];
    await b.queryClient.fetchQuery({
      queryKey,
      queryFn: () =>
        b.transport.requestValidated(
          "/api/v1/accounts/42/categories",
          { method: METHOD },
          categoriesListResponseSchema,
        ),
    });
    response.resolve(Response.json(failure, { status: 400 }));
    expect(await pending).toBeInstanceOf(ApiError);
    expect(b.queryClient.getQueryData(queryKey)).toEqual(categories);
    expect(a.queryClient.getQueryData(queryKey)).toBeUndefined();
    expect(notifyA).not.toHaveBeenCalled();
    expect(notifyB).not.toHaveBeenCalled();
  });

  it("preserves a409 domain code and message for a failed form submission", async () => {
    const duplicate = {
      code: "CATEGORY_ALREADY_EXISTS",
      message: "Категория с таким именем уже существует.",
      statusCode: 409,
    };
    const transport = createApiTransport(
      vi.fn<typeof fetch>(async () =>
        Response.json(duplicate, { status: 409 }),
      ),
    );
    await expect(
      transport.requestValidated(
        "/api/v1/accounts/42/categories",
        {
          method: "POST",
          body: JSON.stringify({ name: "Продукты", type: "expense" }),
        },
        CategoryDTO,
      ),
    ).rejects.toMatchObject(duplicate);
  });

  it.each(["HEAD", "OPTIONS"])(
    "preserves %s on the wire for a void request",
    async (method) => {
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response(null, { status: 204 }),
      );
      const transport = createApiTransport(fetchMock);
      await expect(
        transport.requestVoid("/api/v1/accounts/42/categories", { method }),
      ).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        "/api/v1/accounts/42/categories",
        expect.objectContaining({ method, credentials: "include" }),
      );
    },
  );

  it.each([
    {
      status: 200,
      kind: API_ERROR_KIND.invalidResponse,
      feedback: API_ERROR_FEEDBACK.invalidResponse,
    },
    {
      status: 400,
      kind: API_ERROR_KIND.http,
      feedback: API_ERROR_FEEDBACK.request,
    },
    {
      status: 500,
      kind: API_ERROR_KIND.http,
      feedback: API_ERROR_FEEDBACK.request,
    },
  ])(
    "keeps a failed body read distinct from invalid JSON after HTTP$status",
    async ({ status, kind, feedback }) => {
      const response = Response.json(categories, { status });
      vi.spyOn(response, "json").mockRejectedValue(
        new Error("private-body-read-failure"),
      );
      const runtime = createApiRuntime({
        fetch: vi.fn<typeof fetch>(async () => response),
        notifyError: vi.fn(),
      });
      runtimes.push(runtime);
      const request = runtime.transport.requestValidated(
        "/api/v1/accounts/42/categories",
        {
          method: METHOD,
        },
        categoriesListResponseSchema,
      );
      await expect(request).rejects.toBeInstanceOf(ApiError);
      await expect(request).rejects.toMatchObject({
        kind,
        statusCode: status,
        message: feedback.message,
      });
    },
  );

  it.each([200, 400])(
    "keeps a body-read AbortError as cancellation after HTTP%s headers",
    async (status) => {
      const reason = new DOMException("Pilot body cancelled", "AbortError");
      const response = Response.json(status === 200 ? categories : failure, {
        status,
      });
      vi.spyOn(response, "json").mockRejectedValue(reason);
      const notifyError = vi.fn();
      const runtime = createApiRuntime({
        fetch: vi.fn<typeof fetch>(async () => response),
        notifyError,
      });
      runtimes.push(runtime);
      const queryKey = ["body-cancelled", status];
      runtime.queryClient.setQueryData(queryKey, categories);
      await runtime.queryClient.invalidateQueries({
        queryKey,
        refetchType: "none",
      });
      const result = await runtime.queryClient
        .fetchQuery({
          queryKey,
          queryFn: () =>
            runtime.transport.requestValidated(
              "/api/v1/accounts/42/categories",
              { method: METHOD },
              categoriesListResponseSchema,
            ),
        })
        .catch((error: unknown) => error);
      expect.soft(result).toBe(reason);
      expect.soft(result).not.toBeInstanceOf(ApiError);
      expect.soft(notifyError).not.toHaveBeenCalled();
      expect(runtime.queryClient.getQueryData(queryKey)).toEqual(categories);
    },
  );

  it("keeps an aborted shared-refresh waiter cancelled when refresh fails", async () => {
    const refresh = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/auth/refresh")
        ? refresh.promise
        : Response.json({ statusCode: 401 }, { status: 401 }),
    );
    const runtime = createApiRuntime({
      fetch: fetchMock,
      notifyError: vi.fn(),
    });
    runtimes.push(runtime);
    const controller = new AbortController();
    const first = runtime.transport
      .requestValidated(
        "/api/v1/accounts/42/categories?waiter=first",
        {
          method: METHOD,
          signal: controller.signal,
        },
        categoriesListResponseSchema,
      )
      .catch((error: unknown) => error);
    const second = runtime.transport
      .requestValidated(
        "/api/v1/accounts/42/categories?waiter=second",
        { method: METHOD },
        categoriesListResponseSchema,
      )
      .catch((error: unknown) => error);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const reason = new DOMException(
      "Pilot refresh waiter cancelled",
      "AbortError",
    );
    controller.abort(reason);
    refresh.resolve(
      Response.json(
        { code: "UNAVAILABLE", message: "Technical failure", statusCode: 500 },
        { status: 500 },
      ),
    );
    expect.soft(await first).toBe(reason);
    expect.soft(await second).toBeInstanceOf(ApiError);
    expect(await second).toMatchObject({
      kind: API_ERROR_KIND.http,
      statusCode: 500,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith("/auth/refresh"),
      ),
    ).toHaveLength(1);
  });

  it("shares one validated refresh and never replays a cancelled waiter", async () => {
    const refresh = deferred<Response>();
    const requests = new Map<string, number>();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "/api/v1/auth/refresh") return refresh.promise;
      const count = (requests.get(url) ?? 0) + 1;
      requests.set(url, count);
      return count === 1
        ? Response.json({ statusCode: 401 }, { status: 401 })
        : Response.json(categories);
    });
    const runtime = createApiRuntime({
      fetch: fetchMock,
      notifyError: vi.fn(),
    });
    runtimes.push(runtime);
    const first = new AbortController();
    const second = new AbortController();
    const firstUrl = "/api/v1/accounts/42/categories?type=expense&waiter=first";
    const secondUrl =
      "/api/v1/accounts/42/categories?type=expense&waiter=second";
    const cancelled = runtime.transport.requestValidated(
      firstUrl,
      { method: METHOD, signal: first.signal },
      categoriesListResponseSchema,
    );
    const cancellation = cancelled.catch((error: unknown) => error);
    const surviving = runtime.transport.requestValidated(
      secondUrl,
      { method: METHOD, signal: second.signal },
      categoriesListResponseSchema,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const reason = new DOMException("Pilot waiter stopped", "AbortError");
    first.abort(reason);
    refresh.resolve(Response.json({ success: true }));
    await expect(cancellation).resolves.toBe(reason);
    await expect(surviving).resolves.toEqual(categories);
    expect(requests.get(firstUrl)).toBe(1);
    expect(requests.get(secondUrl)).toBe(2);
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/v1/auth/refresh"),
    ).toHaveLength(1);
    const replay = fetchMock.mock.calls.at(-1);
    expect(replay?.[0]).toBe(secondUrl);
    expect(replay?.[1]?.signal).toBe(second.signal);
    expect(replay?.[1]?.credentials).toBe("include");
  });

  it("rejects an invalid successful refresh body without replay", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ statusCode: 401 }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json({ success: "invalid" }));
    const runtime = createApiRuntime({
      fetch: fetchMock,
      notifyError: vi.fn(),
    });
    runtimes.push(runtime);
    const request = runtime.transport.requestValidated(
      "/api/v1/accounts/42/categories?type=expense",
      { method: METHOD },
      categoriesListResponseSchema,
    );
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: 200,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/v1/auth/refresh");
  });

  it("keeps ApiError, cached data and one prepared feedback for a background failure", async () => {
    const notifyError = vi.fn();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(categories))
      .mockImplementation(async () => Response.json(failure, { status: 400 }));
    const runtime = createApiRuntime({
      fetch: fetchMock,
      notifyError,
    });
    runtimes.push(runtime);
    const queryKey = ["pilot", "categories"];
    const queryFn = ({ signal }: { signal: AbortSignal }) =>
      runtime.transport.requestValidated(
        "/api/v1/accounts/42/categories?type=expense",
        { method: METHOD, signal },
        categoriesListResponseSchema,
      );
    const options = { queryKey, queryFn } as const;
    await expect(runtime.queryClient.fetchQuery(options)).resolves.toEqual(
      categories,
    );
    expect(notifyError).not.toHaveBeenCalled();
    await runtime.queryClient.invalidateQueries({
      queryKey,
      refetchType: "none",
    });
    const rejected = runtime.queryClient.fetchQuery(options);
    await expect(rejected).rejects.toBeInstanceOf(ApiError);
    await expect(rejected).rejects.toMatchObject(failure);
    await Promise.resolve();
    expect(runtime.queryClient.getQueryData(queryKey)).toEqual(categories);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notifyError).toHaveBeenCalledExactlyOnceWith({
      title: "Не удалось выполнить запрос",
      message: failure.message,
    });
  });
});
