import { afterEach, describe, expect, it, vi } from "vitest";

import { deferred } from "./deferred";

const PATH = {
  transaction: "/api/v1/accounts/42/transactions",
  refresh: "/api/v1/auth/refresh",
} as const;
const METHOD = { post: "POST" } as const;
const STATUS = { unauthorized: 401 } as const;
const BODY = JSON.stringify({ amount: 25, categoryId: 7 });
const DIAGNOSTIC_HEADER_PREFIX = "x-budget-diagnostic-";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("transport without an observer", () => {
  it("saves and replays overlapping expenses without creating diagnostic state", async () => {
    vi.resetModules();
    window.sessionStorage.clear();
    vi.useFakeTimers();
    const uuid = vi.spyOn(crypto, "randomUUID");
    const randomBytes = vi.spyOn(crypto, "getRandomValues");
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const listeners = vi.spyOn(window, "addEventListener");
    const delivery = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", delivery);
    const refreshEntered = deferred<void>();
    const refreshResponse = deferred<Response>();
    let attempts = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === PATH.refresh) {
        refreshEntered.resolve();
        return refreshResponse.promise;
      }
      attempts++;
      return attempts <= 2
        ? Response.json({}, { status: STATUS.unauthorized })
        : new Response(null, { status: 204 });
    });
    const { createApiTransport } = await import("../api-transport");
    const transport = createApiTransport(fetchImpl);
    const options = { method: METHOD.post, body: BODY };
    const first = transport.requestVoid(PATH.transaction, options);
    const second = transport.requestVoid(PATH.transaction, options);
    const completed = Promise.all([first, second]);
    await refreshEntered.promise;
    refreshResponse.resolve(Response.json({ success: true }));
    await expect(completed).resolves.toEqual([undefined, undefined]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      PATH.transaction,
      PATH.transaction,
      PATH.refresh,
      PATH.transaction,
      PATH.transaction,
    ]);
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(init?.credentials).toBe("include");
      const headers = Array.from(new Headers(init?.headers).keys());
      expect(
        headers.some((name) => name.startsWith(DIAGNOSTIC_HEADER_PREFIX)),
      ).toBe(false);
      if (url === PATH.transaction) expect(init?.body).toBe(BODY);
    }
    expect(delivery).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
    expect(randomBytes).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    expect(listeners).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
