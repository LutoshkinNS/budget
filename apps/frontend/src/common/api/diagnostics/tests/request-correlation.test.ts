import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { deferred } from "../../tests/deferred.ts";

const ME = "/api/v1/auth/me";
const REFRESH = "/api/v1/auth/refresh";
const LOGIN_REQUESTS = [
  { url: "/api/v1/auth/login", method: "POST" },
  { url: "/api/v1/auth/dev-login", method: "GET" },
] as const;
const DIAGNOSTIC_REQUEST_HEADER = "X-Budget-Diagnostic-Request-Id";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const telemetry = vi.fn<typeof fetch>();
let removeListeners = () => {};
beforeEach(async () => {
  const listeners = vi.spyOn(window, "addEventListener");
  removeListeners = () => {
    for (const [type, listener] of listeners.mock.calls)
      window.removeEventListener(type, listener);
  };
  vi.resetModules();
  window.sessionStorage.clear();
  telemetry.mockReset();
  telemetry.mockImplementation(() =>
    Promise.resolve(Response.json({ success: true })),
  );
  vi.stubGlobal("fetch", telemetry);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const journal = await import("../auth-diagnostic-journal.ts");
  journal.initializeAuthDiagnosticJournal();
  await journal.flushAuthDiagnostics();
  telemetry.mockClear();
});
afterEach(() => {
  removeListeners();
  vi.clearAllTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function deliveredEvents() {
  return telemetry.mock.calls.flatMap(
    ([, init]) => JSON.parse(String(init?.body)).events,
  );
}

describe("request diagnostic correlation", () => {
  it.each(LOGIN_REQUESTS)(
    "adds a correlation header to $url without requiring a client start event",
    async ({ url, method }) => {
      const { createApiTransport } = await import("../../api-transport.ts");
      const { createAuthDiagnostics } = await import(
        "../auth-diagnostics-bootstrap.ts"
      );
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ success: true }));

      await expect(
        createApiTransport(fetchImpl, createAuthDiagnostics()).requestValidated(
          url,
          { method },
          z.object({ success: z.boolean() }),
        ),
      ).resolves.toEqual({ success: true });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]?.[0]).toBe(url);
      expect(
        new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get(
          DIAGNOSTIC_REQUEST_HEADER,
        ),
      ).toMatch(UUID_PATTERN);
    },
  );

  it("keeps the expense action across a 401, refresh and successful retry without leaking input", async () => {
    const { createApiTransport } = await import("../../api-transport.ts");
    const { createAuthDiagnostics } = await import(
      "../auth-diagnostics-bootstrap.ts"
    );
    const { reportTransactionCategorySelected } = await import(
      "../auth-diagnostic-observer.ts"
    );
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const requestContext = reportTransactionCategorySelected();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ statusCode: 401 }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    await createApiTransport(
      fetchImpl,
      createAuthDiagnostics(),
    ).requestValidated(
      "/api/v1/accounts/1/transactions",
      {
        method: "POST",
        ...(requestContext ? { requestContext } : {}),
        body: JSON.stringify({
          amount: 912345,
          description: "PRIVATE_EXPENSE_MARKER",
        }),
      },
      z.object({ success: z.boolean() }),
    );
    await flushAuthDiagnostics();
    await vi.waitFor(() =>
      expect(
        deliveredEvents().filter(
          (event) => event.event === "transaction_request_succeeded",
        ),
      ).toHaveLength(1),
    );
    const events = deliveredEvents();
    const selected = events.find(
      (event) => event.event === "transaction_category_selected",
    );
    expect(selected?.actionId).toBeTypeOf("string");
    const actionId = selected?.actionId;
    const failed = events.find(
      (event) => event.event === "transaction_request_failed",
    );
    const succeeded = events.find(
      (event) => event.event === "transaction_request_succeeded",
    );
    const refresh = events.find(
      (event) => event.event === "auth_refresh_started",
    );
    expect(failed).toMatchObject({
      actionId,
      status: 401,
      durationMs: expect.any(Number),
    });
    expect(succeeded).toMatchObject({
      actionId,
      status: 200,
      durationMs: expect.any(Number),
      refreshId: refresh.refreshId,
    });
    expect(succeeded.requestId).not.toBe(failed.requestId);
    expect(
      new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get(
        "X-Budget-Diagnostic-Request-Id",
      ),
    ).toBe(failed.requestId);
    expect(
      new Headers(fetchImpl.mock.calls[2]?.[1]?.headers).get(
        "X-Budget-Diagnostic-Request-Id",
      ),
    ).toBe(succeeded.requestId);
    expect(JSON.stringify(events)).not.toContain("PRIVATE_EXPENSE_MARKER");
    expect(JSON.stringify(events)).not.toContain("912345");
    expect(
      events.some((event) => event.event === "auth_redirect_started"),
    ).toBe(false);
  });

  it.each([
    [new TypeError("PRIVATE_NETWORK_MESSAGE"), "network"],
    [new DOMException("PRIVATE_ABORT_MESSAGE", "AbortError"), "cancelled"],
  ])("records a rejected profile HTTP call as %s", async (error, reason) => {
    const { createApiTransport } = await import("../../api-transport.ts");
    const { createAuthDiagnostics } = await import(
      "../auth-diagnostics-bootstrap.ts"
    );
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(error);
    await expect(
      createApiTransport(fetchImpl, createAuthDiagnostics()).requestValidated(
        ME,
        {},
        z.object({ success: z.boolean() }),
      ),
    ).rejects.toBeDefined();
    await flushAuthDiagnostics();
    await vi.waitFor(() =>
      expect(deliveredEvents()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "auth_me_failed",
            reason,
            durationMs: expect.any(Number),
          }),
        ]),
      ),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(deliveredEvents())).not.toContain("PRIVATE_");
  });
  it("links a profile to a refresh first started by an unobserved GET", async () => {
    const eventName = {
      refresh: "auth_refresh_started",
      failed: "auth_me_failed",
      succeeded: "auth_me_succeeded",
    } as const;
    const { createApiTransport } = await import("../../api-transport.ts");
    const { createAuthDiagnostics } = await import(
      "../auth-diagnostics-bootstrap.ts"
    );
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const ordinary = "/api/v1/accounts/42/categories";
    const refresh = deferred<Response>();
    const attempts = new Map<string, number>();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === REFRESH) return refresh.promise;
      const path = String(url);
      const count = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, count);
      return count === 1
        ? Response.json({}, { status: 401 })
        : Response.json({ success: true });
    });
    const transport = createApiTransport(fetchImpl, createAuthDiagnostics());
    const schema = z.object({ success: z.boolean() });
    const first = transport.requestValidated(ordinary, {}, schema);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    const profile = transport.requestValidated(ME, {}, schema);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    refresh.resolve(Response.json({ success: true }));
    await expect(Promise.all([first, profile])).resolves.toEqual([
      { success: true },
      { success: true },
    ]);
    await flushAuthDiagnostics();
    await vi.waitFor(() =>
      expect(deliveredEvents()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: eventName.succeeded }),
        ]),
      ),
    );
    const events = deliveredEvents();
    const refreshEvent = events.find(
      (event) => event.event === eventName.refresh,
    );
    expect(refreshEvent?.refreshId).toMatch(UUID_PATTERN);
    for (const event of [eventName.failed, eventName.succeeded]) {
      expect(events.filter((entry) => entry.event === event)).toEqual([
        expect.objectContaining({ refreshId: refreshEvent.refreshId }),
      ]);
    }
    expect(
      fetchImpl.mock.calls.filter(([url]) => url === REFRESH),
    ).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("links simultaneous unauthorized reads to one refresh and their own HTTP attempts", async () => {
    const { createApiTransport } = await import("../../api-transport.ts");
    const { createAuthDiagnostics } = await import(
      "../auth-diagnostics-bootstrap.ts"
    );
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const barrier = deferred<Response>();
    let reads = 0;
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      if (String(input) === REFRESH) return barrier.promise;
      reads++;
      return Promise.resolve(
        reads <= 2
          ? Response.json({ statusCode: 401 }, { status: 401 })
          : Response.json({ success: true }),
      );
    });
    const transport = createApiTransport(fetchImpl, createAuthDiagnostics());
    const first = transport.requestValidated(
      ME,
      {},
      z.object({ success: z.boolean() }),
    );
    const second = transport.requestValidated(
      ME,
      {},
      z.object({ success: z.boolean() }),
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    barrier.resolve(Response.json({ success: true }));
    await Promise.all([first, second]);
    await flushAuthDiagnostics();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const events = telemetry.mock.calls.flatMap(
      ([, init]) => JSON.parse(String(init?.body)).events,
    );
    const attempts = fetchImpl.mock.calls.map(([, options]) =>
      new Headers(options?.headers).get("X-Budget-Diagnostic-Request-Id"),
    );
    expect(new Set(attempts).size).toBe(5);
    for (const id of attempts)
      expect(events).toEqual(
        expect.arrayContaining([expect.objectContaining({ requestId: id })]),
      );
    const refresh = events.find(
      (event) => event.event === "auth_refresh_started",
    );
    expect(refresh?.refreshId).toBeTypeOf("string");
    const related = events.filter(
      (event) => event.refreshId === refresh.refreshId,
    );
    expect(
      new Set(
        related
          .filter((event) => event.requestId)
          .map((event) => event.requestId),
      ).size,
    ).toBeGreaterThanOrEqual(3);
  });
});
