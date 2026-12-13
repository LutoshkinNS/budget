import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { deferred } from "../../tests/deferred.ts";

const ME = "/api/v1/auth/me";
const REFRESH = "/api/v1/auth/refresh";

const telemetry = vi.fn<typeof fetch>();
beforeEach(async () => {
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
  vi.clearAllTimers();
  vi.unstubAllGlobals();
});

function deliveredEvents() {
  return telemetry.mock.calls.flatMap(
    ([, init]) => JSON.parse(String(init?.body)).events,
  );
}

describe("request diagnostic correlation", () => {
  it("keeps the expense action across a 401, refresh and successful retry without leaking input", async () => {
    const { createApiTransport } = await import("../../api-transport.ts");
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const actionId = crypto.randomUUID();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ statusCode: 401 }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    await createApiTransport(fetchImpl).requestValidated(
      "/api/v1/accounts/1/transactions",
      {
        method: "POST",
        diagnosticActionId: actionId,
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
    const { flushAuthDiagnostics } = await import(
      "../auth-diagnostic-journal.ts"
    );
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(error);
    await expect(
      createApiTransport(fetchImpl).requestValidated(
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
  it("links simultaneous unauthorized reads to one refresh and their own HTTP attempts", async () => {
    const { createApiTransport } = await import("../../api-transport.ts");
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
    const transport = createApiTransport(fetchImpl);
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
