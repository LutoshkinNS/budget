import { describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "../api-error";
import { createApiTransport } from "../api-transport";
import { SuccessResponseDTO } from "../generate/model";

import { deferred } from "./deferred";

const PATH = {
  resource: "/api/v1/auth/me",
  refresh: "/api/v1/auth/refresh",
} as const;
const CALLBACK = {
  started: "onRequestStarted",
  completed: "onRequestCompleted",
  refresh: "onRefreshStarted",
  joined: "onRequestJoinedRefresh",
} as const;
const FAILURE = new Error("Diagnostic observer unavailable");
const UNAUTHORIZED = 401;
const SUCCESS = 200;
const INVALID_CALLER_HEADER = "bad name";
const VALID_OBSERVER_HEADER = "X-Observer";
const EXPLICIT_REFRESH_CASES = [
  { status: SUCCESS },
  { status: UNAUTHORIZED },
  { status: SUCCESS, refreshUnauthorized: false },
  { status: UNAUTHORIZED, refreshUnauthorized: false },
] as const;

function throwingObserver() {
  const fail = () => {
    throw FAILURE;
  };
  return {
    onRequestStarted: vi.fn(fail),
    onRequestCompleted: vi.fn(fail),
    onRefreshStarted: vi.fn(fail),
    onRequestJoinedRefresh: vi.fn(fail),
  };
}

describe("optional transport observation", () => {
  it("keeps invalid caller headers a network ApiError when observer headers are valid", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const transport = createApiTransport(fetchImpl, {
      onRequestStarted: () => ({ [VALID_OBSERVER_HEADER]: "valid" }),
    });
    const request = transport.requestVoid(PATH.resource, {
      headers: { [INVALID_CALLER_HEADER]: "value" },
    });
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      kind: API_ERROR_KIND.network,
      statusCode: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(EXPLICIT_REFRESH_CASES)(
    "completes observation once for an explicit refresh with %j",
    async ({ status, ...options }) => {
      const onRequestStarted = vi.fn();
      const onRequestCompleted = vi.fn();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ success: true }, { status }));
      const transport = createApiTransport(fetchImpl, {
        onRequestStarted,
        onRequestCompleted,
      });
      const request = transport.requestValidated(
        PATH.refresh,
        options,
        SuccessResponseDTO,
      );

      if (status === UNAUTHORIZED) {
        await expect(request).rejects.toMatchObject({
          statusCode: UNAUTHORIZED,
        });
      } else {
        await expect(request).resolves.toEqual({ success: true });
      }

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(onRequestStarted).toHaveBeenCalledTimes(1);
      expect(onRequestCompleted).toHaveBeenCalledExactlyOnceWith(
        onRequestStarted.mock.calls[0]?.[0],
        { status, durationMs: expect.any(Number) },
      );
    },
  );

  it("preserves a successful response when an observer supplies malformed headers", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
    const transport = createApiTransport(fetchImpl, {
      onRequestStarted: () => ({ "invalid\nname": "unavailable" }),
    });
    await expect(
      transport.requestVoid(PATH.resource, {
        headers: { Accept: "application/json" },
      }),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, options] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(PATH.resource);
    expect(options).toMatchObject({
      method: "GET",
      credentials: "include",
    });
    expect(Array.from(new Headers(options?.headers).entries())).toEqual([
      ["accept", "application/json"],
    ]);
  });

  it.each(Object.values(CALLBACK))(
    "preserves the shared refresh and both replays when %s throws",
    async (callback) => {
      const observer = {
        onRequestStarted: vi.fn(),
        onRequestCompleted: vi.fn(),
        onRefreshStarted: vi.fn(),
        onRequestJoinedRefresh: vi.fn(),
      };
      observer[callback].mockImplementation(() => {
        throw FAILURE;
      });
      const refreshEntered = deferred<void>();
      const refreshResponse = deferred<Response>();
      let resourceCalls = 0;
      const fetchImpl = vi.fn<typeof fetch>(async (url) => {
        if (String(url) === PATH.refresh) {
          refreshEntered.resolve();
          return refreshResponse.promise;
        }
        return ++resourceCalls <= 2
          ? Response.json({}, { status: UNAUTHORIZED })
          : Response.json({ success: true });
      });
      const transport = createApiTransport(fetchImpl, observer);
      const first = transport.requestValidated(
        PATH.resource,
        {},
        SuccessResponseDTO,
      );
      const second = transport.requestValidated(
        PATH.resource,
        {},
        SuccessResponseDTO,
      );
      const completed = Promise.all([first, second]);
      await refreshEntered.promise;
      refreshResponse.resolve(Response.json({ success: true }));
      await expect(completed).resolves.toEqual([
        { success: true },
        { success: true },
      ]);
      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        PATH.resource,
        PATH.resource,
        PATH.refresh,
        PATH.resource,
        PATH.resource,
      ]);
      expect(observer[callback]).toHaveBeenCalled();
    },
  );

  it("preserves a terminal replay401 when every observer callback throws", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url) === PATH.refresh
        ? Response.json({ success: true })
        : Response.json({}, { status: UNAUTHORIZED }),
    );
    const transport = createApiTransport(fetchImpl, throwingObserver());
    await expect(
      transport.requestValidated(PATH.resource, {}, SuccessResponseDTO),
    ).rejects.toMatchObject({ statusCode: UNAUTHORIZED });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      PATH.resource,
      PATH.refresh,
      PATH.resource,
    ]);
  });

  it("keeps cancellation local while another refresh participant succeeds despite observer failures", async () => {
    const refreshEntered = deferred<void>();
    const refreshResponse = deferred<Response>();
    const controller = new AbortController();
    let resourceCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === PATH.refresh) {
        refreshEntered.resolve();
        return refreshResponse.promise;
      }
      return ++resourceCalls <= 2
        ? Response.json({}, { status: UNAUTHORIZED })
        : Response.json({ success: true });
    });
    const transport = createApiTransport(fetchImpl, throwingObserver());
    const cancelled = transport
      .requestValidated(
        PATH.resource,
        { signal: controller.signal },
        SuccessResponseDTO,
      )
      .catch((error: unknown) => error);
    const successful = transport.requestValidated(
      PATH.resource,
      {},
      SuccessResponseDTO,
    );
    await refreshEntered.promise;
    controller.abort();
    refreshResponse.resolve(Response.json({ success: true }));
    expect(await cancelled).toBe(controller.signal.reason);
    await expect(successful).resolves.toEqual({ success: true });
    expect(resourceCalls).toBe(3);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});
