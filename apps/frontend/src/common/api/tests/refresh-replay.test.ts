import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApiTransport } from "../api-transport";
import { CategoryDTO, SuccessResponseDTO } from "../generate/model";

import { deferred } from "./deferred";

const categoriesListResponseSchema = z.array(CategoryDTO);

const PATH = {
  resource: "/api/v1/accounts/42/categories",
  refresh: "/api/v1/auth/refresh",
  login: "/api/v1/auth/dev-login",
} as const;
const METHOD = { get: "GET", post: "POST" } as const;
const STATUS = { unauthorized: 401 } as const;
const CREDENTIALS = "include";
const FAILURE = {
  validation: {
    message: "Некорректные параметры запроса.",
    statusCode: 400,
  },
  unauthorized: {
    message: "Требуется действительная авторизация.",
    statusCode: 401,
  },
} as const;

function getPath(input: Parameters<typeof fetch>[0]) {
  return input instanceof Request ? input.url : input.toString();
}

function mount(fetchImpl: typeof fetch) {
  const transport = createApiTransport(fetchImpl);
  return (path: string = PATH.resource, options?: RequestInit) =>
    transport.requestValidated(
      path,
      {
        ...options,
        method:
          options?.method ?? (path === PATH.refresh ? METHOD.post : METHOD.get),
      },
      path === PATH.refresh ? SuccessResponseDTO : categoriesListResponseSchema,
    );
}

function failure(status: 400 | 401) {
  return Response.json(
    status === 400 ? FAILURE.validation : FAILURE.unauthorized,
    { status },
  );
}

describe("transport refresh/replay", () => {
  it("preserves the original request through the single replay", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure(STATUS.unauthorized))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json([]));
    const request = mount(fetchMock);
    const controller = new AbortController();
    const url = `${PATH.resource}?type=expense`;
    const options = {
      method: METHOD.post,
      body: JSON.stringify({ name: "Refresh regression", type: "expense" }),
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
    };
    await expect(request(url, options)).resolves.toEqual([]);
    const expected = [url, { ...options, credentials: CREDENTIALS }];
    expect(fetchMock.mock.calls).toEqual([
      expected,
      [
        PATH.refresh,
        {
          method: METHOD.post,
          credentials: CREDENTIALS,
          signal: expect.any(AbortSignal),
        },
      ],
      expected,
    ]);
    expect(fetchMock.mock.calls[1]?.[1]?.signal).not.toBe(controller.signal);
  });

  it("does not refresh or replay a malformed400 request", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => failure(400));
    const request = mount(fetchMock);
    await expect(request()).rejects.toMatchObject(FAILURE.validation);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      PATH.resource,
      expect.objectContaining({ method: METHOD.get, credentials: "include" }),
    );
  });

  it("shares one pending refresh across overlapping401 requests and replays each once", async () => {
    const refreshEntered = deferred<void>();
    const refreshResponse = deferred<Response>();
    let resourceCalls = 0;
    let refreshCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (getPath(input) === PATH.refresh) {
        refreshCalls += 1;
        refreshEntered.resolve();
        return refreshResponse.promise;
      }
      resourceCalls += 1;
      return resourceCalls <= 2 ? failure(401) : Response.json([]);
    });
    const request = mount(fetchMock);
    const first = request();
    const second = request();
    const completed = Promise.all([first, second]);
    await refreshEntered.promise;
    expect(resourceCalls).toBe(2);
    expect(refreshCalls).toBe(1);
    refreshResponse.resolve(Response.json({ success: true }));
    await expect(completed).resolves.toEqual([[], []]);
    expect(resourceCalls).toBe(4);
    expect(refreshCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const [, options] of fetchMock.mock.calls)
      expect(options?.credentials).toBe("include");
  });

  it("keeps pending refreshes isolated between transport instances", async () => {
    const firstRefresh = deferred<Response>();
    const secondRefresh = deferred<Response>();
    const requests = new Map<string, number>();
    let refreshCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = getPath(input);
      if (path === PATH.refresh) {
        refreshCalls += 1;
        return refreshCalls === 1
          ? firstRefresh.promise
          : secondRefresh.promise;
      }
      const count = (requests.get(path) ?? 0) + 1;
      requests.set(path, count);
      return count === 1 ? failure(401) : Response.json([]);
    });
    const firstUrl = `${PATH.resource}?root=first`;
    const secondUrl = `${PATH.resource}?root=second`;
    const first = mount(fetchMock)(firstUrl);
    await vi.waitFor(() => expect(refreshCalls).toBe(1));
    const second = mount(fetchMock)(secondUrl);
    await vi.waitFor(() => expect(refreshCalls).toBe(2));

    firstRefresh.resolve(Response.json({ success: true }));
    await expect(first).resolves.toEqual([]);
    expect(requests.get(firstUrl)).toBe(2);
    expect(requests.get(secondUrl)).toBe(1);

    secondRefresh.resolve(Response.json({ success: true }));
    await expect(second).resolves.toEqual([]);
    expect(requests.get(secondUrl)).toBe(2);
    expect(refreshCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("does not start another refresh when the single replay is still401", async () => {
    const paths: string[] = [];
    const request = mount(
      vi.fn<typeof fetch>(async (input) => {
        const path = getPath(input);
        paths.push(path);
        return path === PATH.refresh
          ? Response.json({ success: true })
          : failure(401);
      }),
    );
    await expect(request()).rejects.toMatchObject({ statusCode: 401 });
    expect(paths).toEqual([PATH.resource, PATH.refresh, PATH.resource]);
  });

  it.each([400, 401] as const)(
    "does not recurse or replay after refresh%s failure",
    async (status) => {
      const paths: string[] = [];
      const request = mount(
        vi.fn<typeof fetch>(async (input) => {
          const path = getPath(input);
          paths.push(path);
          return failure(path === PATH.refresh ? status : 401);
        }),
      );
      await expect(request()).rejects.toMatchObject({ statusCode: status });
      expect(paths).toEqual([PATH.resource, PATH.refresh]);
    },
  );

  it.each([400, 401] as const)(
    "does not recursively refresh a direct refresh%s request",
    async (status) => {
      const fetchMock = vi.fn<typeof fetch>(async () => failure(status));
      const request = mount(fetchMock);
      await expect(request(PATH.refresh)).rejects.toMatchObject({
        statusCode: status,
      });
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        PATH.refresh,
        expect.objectContaining({ method: METHOD.post }),
      );
    },
  );

  it("does not replay an aborted participant while the other request completes", async () => {
    const refreshEntered = deferred<void>();
    const refreshResponse = deferred<Response>();
    const controller = new AbortController();
    let resourceCalls = 0;
    const request = mount(
      vi.fn<typeof fetch>(async (input) => {
        if (getPath(input) === PATH.refresh) {
          refreshEntered.resolve();
          return refreshResponse.promise;
        }
        resourceCalls += 1;
        return resourceCalls <= 2 ? failure(401) : Response.json([]);
      }),
    );
    const first = request(PATH.resource, { signal: controller.signal }).catch(
      (error: unknown) => error,
    );
    const second = request();
    await refreshEntered.promise;
    controller.abort();
    refreshResponse.resolve(Response.json({ success: true }));
    expect(await first).toBe(controller.signal.reason);
    await expect(second).resolves.toEqual([]);
    expect(resourceCalls).toBe(3);
  });
});

it("keeps a login401 terminal when refresh is disabled", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    failure(STATUS.unauthorized),
  );
  const transport = createApiTransport(fetchMock);
  await expect(
    transport.requestValidated(
      PATH.login,
      { method: METHOD.post, refreshUnauthorized: false },
      SuccessResponseDTO,
    ),
  ).rejects.toMatchObject(FAILURE.unauthorized);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(PATH.login, {
    method: METHOD.post,
    credentials: CREDENTIALS,
  });
});
