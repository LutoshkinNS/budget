import { afterEach, describe, expect, it, vi } from "vitest";

const RUNTIME_CONFIG = "__BUDGET_RUNTIME_CONFIG__";
const STORAGE_KEY = "budget-auth-diagnostics-events";
const EVENT = {
  visible: "auth_status_visible",
  loaded: "page_loaded",
} as const;
const RESPONSE = { success: true } as const;
const registrations: Array<[string, EventListenerOrEventListenerObject]> = [];

function watchListeners() {
  const addEventListener = window.addEventListener.bind(window);
  return vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type, listener, options) => {
      registrations.push([type, listener]);
      addEventListener(type, listener, options);
    });
}

function removeListeners() {
  for (const [type, listener] of registrations.splice(0)) {
    window.removeEventListener(type, listener);
  }
}

afterEach(() => {
  removeListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("disabled diagnostic bootstrap", () => {
  it("leaves an undelivered queue untouched and creates no resources until a later enabled reload", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    window.sessionStorage.clear();
    vi.stubGlobal(RUNTIME_CONFIG, { authDiagnosticsEnabled: true });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const delivery = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("Offline"));
    vi.stubGlobal("fetch", delivery);
    const listeners = watchListeners();
    const original = await import("../auth-diagnostic-journal.ts");
    original.initializeAuthDiagnosticJournal();
    original.reportAuthDiagnostic(EVENT.visible);
    await original.flushAuthDiagnostics();
    const queued = window.sessionStorage.getItem(STORAGE_KEY);
    expect(queued).toContain(EVENT.visible);
    const storedEntries = Object.entries(window.sessionStorage);

    removeListeners();
    vi.clearAllTimers();
    listeners.mockClear();
    delivery.mockClear();
    vi.resetModules();
    vi.stubGlobal(RUNTIME_CONFIG, { authDiagnosticsEnabled: false });
    const writes = vi.spyOn(Storage.prototype, "setItem");
    const uuid = vi.spyOn(crypto, "randomUUID");
    const randomBytes = vi.spyOn(crypto, "getRandomValues");
    const { createAuthDiagnostics } = await import(
      "../auth-diagnostics-bootstrap.ts"
    );
    const disabled = await import("../auth-diagnostic-journal.ts");
    expect(createAuthDiagnostics()).toBeUndefined();
    disabled.initializeAuthDiagnosticJournal();
    disabled.reportAuthDiagnostic(EVENT.loaded);
    expect(disabled.getAuthDiagnosticContext()).toBeNull();
    await disabled.flushAuthDiagnostics();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(delivery).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
    expect(randomBytes).not.toHaveBeenCalled();
    expect(listeners).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(Object.entries(window.sessionStorage)).toEqual(storedEntries);

    vi.resetModules();
    vi.stubGlobal(RUNTIME_CONFIG, { authDiagnosticsEnabled: true });
    delivery.mockImplementation(async () => Response.json(RESPONSE));
    const enabled = await import("../auth-diagnostic-journal.ts");
    enabled.initializeAuthDiagnosticJournal();
    await enabled.flushAuthDiagnostics();
    await vi.advanceTimersByTimeAsync(100);
    expect(delivery).toHaveBeenCalled();
    const delivered = delivery.mock.calls
      .map(([, options]) => String(options?.body))
      .join("\n");
    expect(delivered).toContain(EVENT.visible);
    expect(delivered).toContain(EVENT.loaded);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe("[]");
  });
});
