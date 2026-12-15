import { afterEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND } from "../api-error";
import { createApiTransport } from "../api-transport";
import { SuccessResponseDTO } from "../generate/model";

import { deferred } from "./deferred";

const PATH = {
  first: "/api/v1/accounts/42/categories?request=first",
  second: "/api/v1/accounts/42/categories?request=second",
  third: "/api/v1/accounts/42/categories?request=third",
  refresh: "/api/v1/auth/refresh",
} as const;
const METHOD = { post: "POST" } as const;
const STATUS = { unauthorized: 401 } as const;
const REFRESH_DEADLINE_MS = 30_000;
const STAGE = { headers: "headers", body: "body" } as const;
const success = () => Response.json({ success: true });
const unauthorized = () => Response.json({}, { status: STATUS.unauthorized });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("refresh participant lifetime", () => {
  it.each([true, false])(
    "settles an aborted participant before refresh, while survivor success=%s",
    async (succeeds) => {
      const refresh = deferred<Response>();
      const joined = vi.fn();
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, "addEventListener");
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const calls = new Map<string, number>();
      const fetchImpl = vi.fn<typeof fetch>(async (url) => {
        if (url === PATH.refresh) return refresh.promise;
        const path = String(url);
        const count = (calls.get(path) ?? 0) + 1;
        calls.set(path, count);
        return count === 1 ? unauthorized() : success();
      });
      const transport = createApiTransport(fetchImpl, {
        onRequestJoinedRefresh: joined,
      });
      const aborted = transport
        .requestValidated(
          PATH.first,
          { signal: controller.signal },
          SuccessResponseDTO,
        )
        .catch((error: unknown) => error);
      const settled = vi.fn();
      void aborted.then(settled);
      const survivor = transport
        .requestValidated(PATH.second, {}, SuccessResponseDTO)
        .catch((error: unknown) => error);
      try {
        await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2));
        controller.abort();
        await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce(), {
          timeout: 200,
        });
        expect(await aborted).toBe(controller.signal.reason);
        expect(calls.get(PATH.first)).toBe(1);
        const refreshSignal = fetchImpl.mock.calls.find(
          ([url]) => url === PATH.refresh,
        )?.[1]?.signal;
        expect(refreshSignal?.aborted ?? false).toBe(false);
        expect(refreshSignal).not.toBe(controller.signal);
        expect(
          remove.mock.calls.filter(([name]) => name === "abort"),
        ).toHaveLength(
          add.mock.calls.filter(([name]) => name === "abort").length,
        );
        refresh.resolve(succeeds ? success() : unauthorized());
        if (succeeds) expect(await survivor).toEqual({ success: true });
        else
          expect(await survivor).toMatchObject({
            statusCode: STATUS.unauthorized,
          });
        expect(calls.get(PATH.second)).toBe(succeeds ? 2 : 1);
      } finally {
        refresh.resolve(success());
        await Promise.all([aborted, survivor]);
      }
    },
  );

  it("does not start HTTP or refresh for an already aborted participant", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn<typeof fetch>(async () => unauthorized());
    const transport = createApiTransport(fetchImpl);
    await expect(
      transport.requestValidated(
        PATH.first,
        { signal: controller.signal },
        SuccessResponseDTO,
      ),
    ).rejects.toBe(controller.signal.reason);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("removes the participant abort listener after successful shared refresh", async () => {
    const refresh = deferred<Response>();
    const entered = deferred<void>();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === PATH.refresh) {
        entered.resolve();
        return refresh.promise;
      }
      return ++calls === 1 ? unauthorized() : success();
    });
    const result = createApiTransport(fetchImpl).requestValidated(
      PATH.first,
      { signal: controller.signal },
      SuccessResponseDTO,
    );
    await entered.promise;
    refresh.resolve(success());
    await expect(result).resolves.toEqual({ success: true });
    const added = add.mock.calls.filter(([name]) => name === "abort");
    const removed = remove.mock.calls.filter(([name]) => name === "abort");
    expect(added.length).toBeGreaterThan(0);
    expect(removed.map(([, listener]) => listener)).toEqual(
      added.map(([, listener]) => listener),
    );
  });

  it("handles a late refresh rejection after every participant has left", async () => {
    const refresh = deferred<Response>();
    const joined = vi.fn();
    const controllers = [new AbortController(), new AbortController()];
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      url === PATH.refresh ? refresh.promise : unauthorized(),
    );
    const transport = createApiTransport(fetchImpl, {
      onRequestJoinedRefresh: joined,
    });
    const results = controllers.map((controller, index) =>
      transport
        .requestValidated(
          index === 0 ? PATH.first : PATH.second,
          { signal: controller.signal },
          SuccessResponseDTO,
        )
        .catch((error: unknown) => error),
    );
    const settled = vi.fn();
    void Promise.all(results).then(settled);
    try {
      await vi.waitFor(() => expect(joined).toHaveBeenCalledTimes(2));
      controllers.forEach((controller) => controller.abort());
      await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce(), {
        timeout: 200,
      });
      expect(await Promise.all(results)).toEqual(
        controllers.map((controller) => controller.signal.reason),
      );
    } finally {
      refresh.reject(new TypeError("Refresh disconnected"));
      await Promise.all(results);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("preserves cancellation when abort races with refresh completion", async () => {
    const refresh = deferred<Response>();
    const entered = deferred<void>();
    const controller = new AbortController();
    let resourceCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === PATH.refresh) {
        entered.resolve();
        return refresh.promise;
      }
      resourceCalls++;
      return unauthorized();
    });
    const result = createApiTransport(fetchImpl).requestValidated(
      PATH.first,
      { signal: controller.signal },
      SuccessResponseDTO,
    );
    const observed = result.catch((error: unknown) => error);
    await entered.promise;
    refresh.resolve(success());
    controller.abort();
    expect(await observed).toBe(controller.signal.reason);
    expect(resourceCalls).toBe(1);
  });
});

describe("shared refresh deadline", () => {
  it.each(Object.values(STAGE))(
    "releases all waiters and allows a new episode after a deadline during %s",
    async (stage) => {
      vi.useFakeTimers();
      const held = deferred<Response>();
      const entered = deferred<void>();
      const calls = new Map<string, number>();
      let refreshes = 0;
      let finishBody = () => {};
      const fetchImpl = vi.fn<typeof fetch>(async (url) => {
        if (url === PATH.refresh) {
          refreshes++;
          if (refreshes > 1) return success();
          entered.resolve();
          return stage === STAGE.headers
            ? held.promise
            : new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    finishBody = () => {
                      controller.enqueue(
                        new TextEncoder().encode(
                          JSON.stringify({ success: true }),
                        ),
                      );
                      controller.close();
                    };
                  },
                }),
              );
        }
        const path = String(url);
        const count = (calls.get(path) ?? 0) + 1;
        calls.set(path, count);
        return count === 1 ? unauthorized() : success();
      });
      const transport = createApiTransport(fetchImpl);
      const options = {
        method: METHOD.post,
        body: JSON.stringify({ amount: 25 }),
      };
      const results = [PATH.first, PATH.second].map((path) =>
        transport
          .requestValidated(path, options, SuccessResponseDTO)
          .catch((error: unknown) => error),
      );
      try {
        await entered.promise;
        await vi.advanceTimersByTimeAsync(1);
        const third = transport
          .requestValidated(PATH.third, options, SuccessResponseDTO)
          .catch((error: unknown) => error);
        results.push(third);
        const settled = vi.fn();
        void Promise.all(results).then(settled);
        await vi.advanceTimersByTimeAsync(REFRESH_DEADLINE_MS);
        expect(settled).toHaveBeenCalledOnce();
        for (const result of await Promise.all(results)) {
          expect(result).toMatchObject({
            kind: API_ERROR_KIND.network,
            statusCode: 0,
          });
        }
        expect(refreshes).toBe(1);
        expect([...calls.values()]).toEqual([1, 1, 1]);
        expect(
          fetchImpl.mock.calls.find(([url]) => url === PATH.refresh)?.[1]
            ?.signal?.aborted,
        ).toBe(true);
        await expect(
          transport.requestValidated(PATH.first, options, SuccessResponseDTO),
        ).resolves.toEqual({ success: true });
        const newPath = `${PATH.first}&episode=next`;
        await expect(
          transport.requestValidated(newPath, {}, SuccessResponseDTO),
        ).resolves.toEqual({ success: true });
        expect(refreshes).toBe(2);
        held.resolve(success());
        await vi.advanceTimersByTimeAsync(1);
        expect(refreshes).toBe(2);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        held.resolve(success());
        finishBody();
        await vi.advanceTimersByTimeAsync(1);
        await Promise.all(results);
      }
    },
  );
});
