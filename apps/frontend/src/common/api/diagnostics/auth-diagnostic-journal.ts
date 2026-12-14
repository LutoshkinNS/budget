import {
  AuthDiagnosticEventDTO,
  authDiagnosticEventDTODroppedCountMax,
  type AuthDiagnosticEventDTOOutput,
  type AuthDiagnosticEventNameDTOOutput,
  type AuthDiagnosticReasonDTOOutput,
  type AuthDiagnosticVisibilityDTOOutput,
} from "@/common/api/generate/model";

import { isAuthDiagnosticsEnabled } from "./auth-diagnostics-config.ts";

const STORAGE_KEYS = {
  tabId: "budget-auth-diagnostics-tab-id",
  events: "budget-auth-diagnostics-events",
  sequence: "budget-auth-diagnostics-sequence",
} as const;

const LIMITS = {
  queueEvents: 200,
  queueBytes: 256 * 1024,
  batchEvents: 20,
  batchBytes: 32 * 1024,
} as const;

export type AuthDiagnosticEventName = AuthDiagnosticEventNameDTOOutput;
export type AuthDiagnosticReason = AuthDiagnosticReasonDTOOutput;
export type AuthDiagnosticFields = Partial<
  Pick<
    AuthDiagnosticEventDTOOutput,
    | "actionId"
    | "requestId"
    | "refreshId"
    | "status"
    | "durationMs"
    | "reason"
    | "droppedCount"
  >
>;
type AuthDiagnosticEvent = AuthDiagnosticEventDTOOutput;

type JournalContext = {
  tabId: string;
  pageId: string;
};

let context: JournalContext | null = null;
let flushing: Promise<void> | null = null;
let memoryQueue: AuthDiagnosticEvent[] = [];
let retryTimer: number | null = null;
let memorySequence = 0;
let initialized = false;
let queueHydrated = false;

function getContext(): JournalContext | null {
  if (typeof window === "undefined") return null;
  if (context) return context;

  try {
    const storedTabId = window.sessionStorage.getItem(STORAGE_KEYS.tabId);
    const tabId = isUuid(storedTabId) ? storedTabId : createUuid();
    window.sessionStorage.setItem(STORAGE_KEYS.tabId, tabId);
    context = { tabId, pageId: createUuid() };
  } catch {
    context = { tabId: createUuid(), pageId: createUuid() };
  }
  return context;
}

function readQueue(): AuthDiagnosticEvent[] {
  if (queueHydrated) return memoryQueue;
  queueHydrated = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEYS.events);
    if (!raw) return memoryQueue;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) memoryQueue = parsed.filter(isDiagnosticEvent);
  } catch {
    // При недоступном sessionStorage источником данных становится память.
  }
  return memoryQueue;
}

function writeQueue(events: AuthDiagnosticEvent[]) {
  memoryQueue = events;
  queueHydrated = true;
  try {
    window.sessionStorage.setItem(STORAGE_KEYS.events, JSON.stringify(events));
  } catch {
    // Очередь останется в памяти до восстановления доступа к storage.
  }
}

function isDiagnosticEvent(value: unknown): value is AuthDiagnosticEvent {
  return AuthDiagnosticEventDTO.safeParse(value).success;
}

function nextSequence(): number {
  let next = memorySequence + 1;
  try {
    const current = Number(
      window.sessionStorage.getItem(STORAGE_KEYS.sequence),
    );
    if (Number.isSafeInteger(current) && current >= 0) {
      next = Math.max(next, current + 1);
    }
    window.sessionStorage.setItem(STORAGE_KEYS.sequence, String(next));
  } catch {
    // Порядок событий остаётся монотонным и при отказе sessionStorage.
  }
  memorySequence = next;
  return next;
}

function getDisplayMode(): string {
  try {
    return window.matchMedia("(display-mode: standalone)").matches
      ? "standalone"
      : "browser";
  } catch {
    return "browser";
  }
}

function getBuildVersion(): string {
  return (import.meta.env.VITE_APP_VERSION || "dev").slice(0, 64);
}

function getVisibility(): AuthDiagnosticVisibilityDTOOutput {
  return document.visibilityState === "visible" ? "visible" : "hidden";
}

export function createDiagnosticId(): string {
  if (!isAuthDiagnosticsEnabled()) return "";
  return createUuid();
}

function createUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    try {
      return crypto.randomUUID();
    } catch {
      // При отказе UUID API используем запасной генератор ниже.
    }
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    try {
      crypto.getRandomValues(bytes);
    } catch {
      fillRandomBytes(bytes);
    }
  } else {
    fillRandomBytes(bytes);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

function fillRandomBytes(bytes: Uint8Array): void {
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
}

function isUuid(value: string | null): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  );
}

export function getAuthDiagnosticContext(): JournalContext | null {
  if (!isAuthDiagnosticsEnabled()) return null;
  return getContext();
}

export function isAuthDiagnosticJournalInitialized(): boolean {
  return isAuthDiagnosticsEnabled() && initialized;
}

export function reportAuthDiagnostic(
  event: AuthDiagnosticEventName,
  fields: AuthDiagnosticFields = {},
) {
  if (!isAuthDiagnosticsEnabled()) return;
  const session = getContext();
  if (!session) return;

  const diagnostic: AuthDiagnosticEvent = {
    ...fields,
    eventId: createDiagnosticId(),
    tabId: session.tabId,
    pageId: session.pageId,
    sequence: nextSequence(),
    occurredAt: new Date().toISOString(),
    event,
    buildVersion: getBuildVersion(),
    displayMode: getDisplayMode(),
    online: navigator.onLine,
    visibility: getVisibility(),
  };

  const queue = appendWithBounds([...readQueue(), diagnostic]);
  writeQueue(queue);
  if (initialized) void flushAuthDiagnostics();
}

function appendWithBounds(
  events: AuthDiagnosticEvent[],
): AuthDiagnosticEvent[] {
  let droppedCount = 0;
  const retained = [...events];
  while (
    retained.length > LIMITS.queueEvents - 1 ||
    getUtf8ByteLength(JSON.stringify(retained)) > LIMITS.queueBytes - 512
  ) {
    const dropped = retained.shift();
    if (dropped) droppedCount += 1 + (dropped.droppedCount ?? 0);
  }
  if (droppedCount === 0) return retained;

  const session = getContext();
  if (!session) return retained;
  retained.push({
    eventId: createDiagnosticId(),
    tabId: session.tabId,
    pageId: session.pageId,
    sequence: nextSequence(),
    occurredAt: new Date().toISOString(),
    event: "diagnostic_events_dropped",
    buildVersion: getBuildVersion(),
    displayMode: getDisplayMode(),
    online: navigator.onLine,
    visibility: getVisibility(),
    droppedCount: Math.min(droppedCount, authDiagnosticEventDTODroppedCountMax),
  });
  return retained;
}

function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function flushAuthDiagnostics(): Promise<void> {
  if (!isAuthDiagnosticsEnabled()) return Promise.resolve();
  if (flushing) return flushing;
  flushing = flushQueue().finally(() => {
    flushing = null;
  });
  return flushing;
}

export function initializeAuthDiagnosticJournal(): void {
  if (
    !isAuthDiagnosticsEnabled() ||
    initialized ||
    typeof window === "undefined"
  )
    return;
  initialized = true;
  window.addEventListener("online", () => void flushAuthDiagnostics());
  window.addEventListener("focus", () => reportAuthDiagnostic("app_resumed"));
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) reportAuthDiagnostic("app_resumed");
  });
  reportAuthDiagnostic("page_loaded");
}

async function flushQueue(): Promise<void> {
  if (!isAuthDiagnosticsEnabled()) return;
  const queue = readQueue();
  if (!queue.length) return;

  const batch: AuthDiagnosticEvent[] = [];
  for (const event of queue.slice(0, LIMITS.batchEvents)) {
    const candidate = [...batch, event];
    if (
      getUtf8ByteLength(JSON.stringify({ events: candidate })) >
      LIMITS.batchBytes
    ) {
      break;
    }
    batch.push(event);
  }
  if (!batch.length) return;

  try {
    const response = await fetch("/api/v1/auth/client-event", {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: batch }),
    });
    if (response.status !== 200) {
      scheduleRetry();
      return;
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (
      typeof body !== "object" ||
      body === null ||
      !("success" in body) ||
      body.success !== true
    ) {
      scheduleRetry();
      return;
    }

    const acknowledged = new Set(batch.map(({ eventId }) => eventId));
    writeQueue(readQueue().filter(({ eventId }) => !acknowledged.has(eventId)));
    if (readQueue().length) scheduleRetry(0);
  } catch {
    scheduleRetry();
  }
}

function scheduleRetry(delayMs = 5_000) {
  if (!isAuthDiagnosticsEnabled()) return;
  if (retryTimer !== null) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void flushAuthDiagnostics();
  }, delayMs);
}
