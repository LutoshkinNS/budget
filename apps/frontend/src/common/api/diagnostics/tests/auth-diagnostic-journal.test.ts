import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENDPOINT = "/api/v1/auth/client-event";
const fetchMock = vi.fn<typeof fetch>();
let removeListeners = () => {};

beforeEach(async () => {
  vi.useFakeTimers();
  const listeners = vi.spyOn(window, "addEventListener");
  removeListeners = () => {
    for (const [type, listener] of listeners.mock.calls)
      window.removeEventListener(type, listener);
  };
  vi.resetModules();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  fetchMock.mockImplementation(() =>
    Promise.resolve(Response.json({ success: true })),
  );
  const log = await journal();
  log.initializeAuthDiagnosticJournal();
  await log.flushAuthDiagnostics();
  fetchMock.mockReset();
});

afterEach(() => {
  removeListeners();
  vi.clearAllTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function journal() {
  return import("../auth-diagnostic-journal.ts");
}

function sentEvents() {
  return fetchMock.mock.calls.flatMap(([input, init]) => {
    expect(input).toBe(ENDPOINT);
    const body: unknown = JSON.parse(String(init?.body));
    if (typeof body !== "object" || body === null || !("events" in body)) {
      throw new Error("Expected diagnostic event batch");
    }
    if (!Array.isArray(body.events)) throw new Error("Expected event array");
    return body.events;
  });
}

describe("browser diagnostic journal", () => {
  it("does not revive an acknowledged persisted tail when storage writes are denied", async () => {
    fetchMock.mockRejectedValue(new TypeError("Offline"));
    const log = await journal();
    log.reportAuthDiagnostic("auth_status_visible");
    await log.flushAuthDiagnostics();
    const original = sentEvents()[0];
    expect(
      window.sessionStorage.getItem("budget-auth-diagnostics-events"),
    ).toContain(original.eventId);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Quota exceeded");
    });
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    await log.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentEvents()).toEqual([original]);

    fetchMock.mockReset();
    fetchMock.mockRejectedValue(new TypeError("Offline"));
    for (let index = 0; index < 250; index++)
      log.reportAuthDiagnostic("transaction_form_opened");
    await log.flushAuthDiagnostics();
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    await log.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(60_000);
    const delivered = sentEvents();
    expect(delivered.length).toBeLessThanOrEqual(200);
    expect(delivered.some((event) => event.eventId === original.eventId)).toBe(
      false,
    );
    const losses = delivered
      .filter((event) => event.event === "diagnostic_events_dropped")
      .reduce((sum, event) => sum + event.droppedCount, 0);
    expect(
      delivered.filter((event) => event.event === "transaction_form_opened")
        .length + losses,
    ).toBe(250);
  });
  it("retries the same IDs when connectivity returns without refreshing or observing delivery", async () => {
    fetchMock.mockRejectedValue(new TypeError("Offline"));
    const log = await journal();
    log.reportAuthDiagnostic("auth_redirect_started", { reason: "timeout" });
    await log.flushAuthDiagnostics();
    const offline = sentEvents()[0];
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(sentEvents()).toEqual([offline]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("keeps new events in memory when only storage writes become unavailable", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Quota exceeded");
    });
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const log = await journal();
    log.reportAuthDiagnostic("transaction_form_opened");
    log.reportAuthDiagnostic("auth_status_visible");
    await log.flushAuthDiagnostics();
    await vi.waitFor(() =>
      expect(sentEvents().map((event) => event.event)).toEqual([
        "transaction_form_opened",
        "auth_status_visible",
      ]),
    );
    expect(new Set(sentEvents().map((event) => event.sequence)).size).toBe(2);
  });
  it.each([null, { success: false }, { unrelated: true }])(
    "keeps an unconfirmed 2xx batch for a retry: %j",
    async (body) => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValueOnce(Response.json(body));
      fetchMock.mockImplementation(() =>
        Promise.resolve(Response.json({ success: true })),
      );
      const log = await journal();
      log.reportAuthDiagnostic("page_loaded");
      await log.flushAuthDiagnostics();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const events = sentEvents();
      expect(events[0].eventId).toBe(events[1].eventId);
    },
  );

  it("delivers an offline tail after reload with its original event and page identifiers", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("Offline"));
    const first = await journal();
    first.reportAuthDiagnostic("auth_status_visible");
    await first.flushAuthDiagnostics();
    const original = sentEvents()[0];
    vi.clearAllTimers();
    vi.resetModules();
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const reloaded = await journal();
    reloaded.initializeAuthDiagnosticJournal();
    await reloaded.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(100);
    const delivered = sentEvents();
    expect(delivered).toEqual(expect.arrayContaining([original]));
    const current = delivered.find((event) => event.event === "page_loaded");
    expect(current.tabId).toBe(original.tabId);
    expect(current.pageId).not.toBe(original.pageId);
    expect(current.sequence).toBeGreaterThan(original.sequence);
  });

  it("bounds an offline queue and reports the number of discarded events", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("Offline"));
    const log = await journal();
    for (let index = 0; index < 250; index++) {
      log.reportAuthDiagnostic("transaction_form_opened");
    }
    await log.flushAuthDiagnostics();
    const raw = window.sessionStorage.getItem("budget-auth-diagnostics-events");
    expect(raw).not.toBeNull();
    expect(new TextEncoder().encode(raw ?? "").byteLength).toBeLessThanOrEqual(
      256 * 1024,
    );
    const queued: unknown = JSON.parse(raw ?? "null");
    expect(Array.isArray(queued) && queued.length <= 200).toBe(true);
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    await log.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(60_000);
    const delivered = sentEvents();
    const losses = delivered.filter(
      (event) => event.event === "diagnostic_events_dropped",
    );
    const dropped = losses.reduce((sum, event) => sum + event.droppedCount, 0);
    expect(dropped).toBeGreaterThanOrEqual(50);
    expect(
      delivered.filter((event) => event.event === "transaction_form_opened")
        .length + dropped,
    ).toBe(250);
    for (const [, init] of fetchMock.mock.calls) {
      expect(
        new TextEncoder().encode(String(init?.body)).byteLength,
      ).toBeLessThanOrEqual(32 * 1024);
      const body: unknown = JSON.parse(String(init?.body));
      expect(
        typeof body === "object" &&
          body !== null &&
          "events" in body &&
          Array.isArray(body.events) &&
          body.events.length <= 20,
      ).toBe(true);
    }
  });
  it("drains more than one batch after acknowledgement without another UI event", async () => {
    let release: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const log = await journal();
    for (let index = 0; index < 45; index++)
      log.reportAuthDiagnostic("page_loaded");
    release?.(Response.json({ success: true }));
    await log.flushAuthDiagnostics();
    await vi.waitFor(() => expect(sentEvents()).toHaveLength(45));
    expect(new Set(sentEvents().map((event) => event.eventId)).size).toBe(45);
  });

  it("keeps events in memory when session storage is denied", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Denied");
    });
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const log = await journal();
    log.reportAuthDiagnostic("auth_redirect_started", { reason: "timeout" });
    await log.flushAuthDiagnostics();
    expect(sentEvents()).toEqual([
      expect.objectContaining({
        event: "auth_redirect_started",
        reason: "timeout",
      }),
    ]);
  });

  it("retries a transient rejection without waiting for another user action", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const log = await journal();
    log.reportAuthDiagnostic("page_loaded");
    await log.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const events = sentEvents();
    expect(events[0].eventId).toBe(events[1].eventId);
  });

  it("keeps a tab identifier while a reload changes the page identifier", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    const first = await journal();
    const before = first.getAuthDiagnosticContext();
    first.reportAuthDiagnostic("page_loaded");
    await first.flushAuthDiagnostics();
    vi.resetModules();
    const second = await journal();
    const after = second.getAuthDiagnosticContext();
    expect(after?.tabId).toBe(before?.tabId);
    expect(after?.pageId).not.toBe(before?.pageId);
  });
});
