import { describe, expect, it, vi } from "vitest";

import {
  type ApiRequestObservation,
  type ApiRequestOutcome,
  createApiTransport,
} from "../api-transport";
import { SuccessResponseDTO } from "../generate/model";

import { deferred } from "./deferred";

const PATH = {
  resource: "/api/v1/auth/me",
  other: "/api/v1/accounts/42/categories",
  refresh: "/api/v1/auth/refresh",
} as const;
const STATUS = {
  ok: 200,
  unauthorized: 401,
  unavailable: 503,
  empty: 204,
} as const;
const HEADER = { diagnostic: "X-Attempt", original: "X-Original" } as const;
const EVENT = { joined: "joined", completed: "completed" } as const;
const unauthorized = () => Response.json({}, { status: STATUS.unauthorized });
const success = () => Response.json({ success: true });

describe("transport refresh lifetime", () => {
  it.each([STATUS.ok, STATUS.unavailable])(
    "releases a completed refresh after HTTP %s for the next episode",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(unauthorized())
        .mockResolvedValueOnce(Response.json({ success: true }, { status }));
      if (status === STATUS.ok) fetchImpl.mockResolvedValueOnce(success());
      fetchImpl
        .mockResolvedValueOnce(unauthorized())
        .mockResolvedValueOnce(success())
        .mockResolvedValueOnce(success());
      const transport = createApiTransport(fetchImpl);
      const first = transport.requestValidated(
        PATH.resource,
        {},
        SuccessResponseDTO,
      );
      if (status === STATUS.ok)
        await expect(first).resolves.toEqual({ success: true });
      else await expect(first).rejects.toMatchObject({ statusCode: status });
      await expect(
        transport.requestValidated(PATH.resource, {}, SuccessResponseDTO),
      ).resolves.toEqual({ success: true });
      expect(
        fetchImpl.mock.calls.filter(([url]) => url === PATH.refresh),
      ).toHaveLength(2);
      expect(fetchImpl).toHaveBeenCalledTimes(status === STATUS.ok ? 6 : 5);
    },
  );

  it("reuses the successful refresh for a late 401 from the same session", async () => {
    const lateResponse = deferred<Response>();
    let firstCalls = 0;
    let lateCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === PATH.refresh) return success();
      if (url === PATH.resource)
        return ++firstCalls === 1 ? unauthorized() : success();
      return ++lateCalls === 1 ? lateResponse.promise : success();
    });
    const transport = createApiTransport(fetchImpl);
    const first = transport.requestValidated(
      PATH.resource,
      {},
      SuccessResponseDTO,
    );
    const late = transport.requestValidated(PATH.other, {}, SuccessResponseDTO);
    await expect(first).resolves.toEqual({ success: true });
    lateResponse.resolve(unauthorized());
    await expect(late).resolves.toEqual({ success: true });
    expect(
      fetchImpl.mock.calls.filter(([url]) => url === PATH.refresh),
    ).toHaveLength(1);
    expect(firstCalls).toBe(2);
    expect(lateCalls).toBe(2);
  });

  it("shares the same refresh between JSON and void requests", async () => {
    const refresh = deferred<Response>();
    const joined = vi.fn();
    const counts = new Map<string, number>();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === PATH.refresh) return refresh.promise;
      const path = String(url);
      const count = (counts.get(path) ?? 0) + 1;
      counts.set(path, count);
      return count === 1
        ? unauthorized()
        : url === PATH.resource
          ? success()
          : new Response(null, { status: STATUS.empty });
    });
    const transport = createApiTransport(fetchImpl, {
      onRequestJoinedRefresh: joined,
    });
    const both = Promise.all([
      transport.requestValidated(PATH.resource, {}, SuccessResponseDTO),
      transport.requestVoid(PATH.other, {}),
    ]);
    await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2));
    refresh.resolve(success());
    await expect(both).resolves.toEqual([{ success: true }, undefined]);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(joined.mock.calls[0]?.[1]).toBe(joined.mock.calls[1]?.[1]);
  });

  it("joins a newer pending refresh before spending a late request's only replay", async () => {
    const lateResponse = deferred<Response>();
    const secondRefresh = deferred<Response>();
    const secondEntered = deferred<void>();
    const joined = vi.fn();
    const counts = new Map<string, number>();
    const freshPath = `${PATH.resource}?episode=fresh`;
    let refreshes = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === PATH.refresh) {
        if (++refreshes === 1) return success();
        secondEntered.resolve();
        return secondRefresh.promise;
      }
      const path = String(url);
      const count = (counts.get(path) ?? 0) + 1;
      counts.set(path, count);
      if (count > 1) return success();
      return path === PATH.other ? lateResponse.promise : unauthorized();
    });
    const transport = createApiTransport(fetchImpl, {
      onRequestJoinedRefresh: joined,
    });
    const late = transport.requestValidated(PATH.other, {}, SuccessResponseDTO);
    const first = transport.requestValidated(
      PATH.resource,
      {},
      SuccessResponseDTO,
    );
    await expect(first).resolves.toEqual({ success: true });
    const fresh = transport.requestValidated(freshPath, {}, SuccessResponseDTO);
    try {
      await secondEntered.promise;
      lateResponse.resolve(unauthorized());
      await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(3));
      expect(counts.get(PATH.other)).toBe(1);
      expect(joined.mock.calls[2]?.[1]).toBe(joined.mock.calls[1]?.[1]);
      secondRefresh.resolve(success());
      await expect(Promise.all([late, fresh])).resolves.toEqual([
        { success: true },
        { success: true },
      ]);
      expect(counts.get(PATH.other)).toBe(2);
      expect(refreshes).toBe(2);
    } finally {
      lateResponse.resolve(unauthorized());
      secondRefresh.resolve(success());
      await Promise.allSettled([late, fresh]);
    }
  });

  it("publishes a refresh before a synchronous observer starts another request", async () => {
    const refresh = deferred<Response>();
    const joined = vi.fn();
    let reads = 0;
    let nested: Promise<unknown> | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      url === PATH.refresh
        ? refresh.promise
        : ++reads <= 2
          ? unauthorized()
          : success(),
    );
    const transport = createApiTransport(fetchImpl, {
      onRequestJoinedRefresh: joined,
      onRefreshStarted: () => {
        nested = transport.requestValidated(PATH.other, {}, SuccessResponseDTO);
      },
    });
    const first = transport.requestValidated(
      PATH.resource,
      {},
      SuccessResponseDTO,
    );
    await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2));
    refresh.resolve(success());
    await expect(first).resolves.toEqual({ success: true });
    await expect(nested).resolves.toEqual({ success: true });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(joined.mock.calls[0]?.[1]).toBe(joined.mock.calls[1]?.[1]);
  });

  it("joins before completing 401 and regenerates attempt headers without replacing caller headers", async () => {
    const refresh = deferred<Response>();
    const events: string[] = [];
    const context = {};
    let attempts = 0;
    const started = vi.fn((_request: ApiRequestObservation) => ({
      [HEADER.diagnostic]: String(++attempts),
      [HEADER.original]: "observer",
    }));
    const joined = vi.fn(
      (_request: ApiRequestObservation, _context: object) => {
        events.push(EVENT.joined);
      },
    );
    const completed = vi.fn(
      (_request: ApiRequestObservation, outcome: ApiRequestOutcome) => {
        if (outcome.status === STATUS.unauthorized)
          events.push(EVENT.completed);
      },
    );
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockImplementationOnce(() => refresh.promise)
      .mockResolvedValueOnce(success());
    const transport = createApiTransport(fetchImpl, {
      onRequestStarted: started,
      onRequestJoinedRefresh: joined,
      onRequestCompleted: completed,
    });
    const request = transport.requestValidated(
      PATH.resource,
      {
        requestContext: context,
        headers: { [HEADER.original]: "caller" },
      },
      SuccessResponseDTO,
    );
    await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(1));
    expect(events).toEqual([EVENT.joined, EVENT.completed]);
    expect(completed).toHaveBeenCalledTimes(1);
    refresh.resolve(success());
    await expect(request).resolves.toEqual({ success: true });
    expect(completed).toHaveBeenCalledTimes(3);
    const initial = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    const replay = new Headers(fetchImpl.mock.calls[2]?.[1]?.headers);
    expect(initial.get(HEADER.original)).toBe("caller");
    expect(replay.get(HEADER.original)).toBe("caller");
    expect(replay.get(HEADER.diagnostic)).not.toBe(
      initial.get(HEADER.diagnostic),
    );
    expect(started.mock.calls[0]?.[0]).toMatchObject({
      requestContext: context,
    });
    expect(started.mock.calls[2]?.[0]).toMatchObject({
      requestContext: context,
      refreshContext: joined.mock.calls[0]?.[1],
    });
    for (const [, options] of fetchImpl.mock.calls) {
      expect(options).not.toHaveProperty("requestContext");
      expect(options).not.toHaveProperty("refreshUnauthorized");
    }
  });
});
