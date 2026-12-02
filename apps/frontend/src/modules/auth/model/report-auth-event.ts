import type { ApiTransport } from "@/common/api/api-transport.ts";
import { authClientEvent } from "@/common/api/generate/authentication/authentication.gen.ts";

export type AuthClientEventName =
  | "page_loaded"
  | "widget_script_loaded"
  | "widget_script_failed"
  | "auth_callback"
  | "login_started"
  | "login_succeeded"
  | "login_failed"
  | "session_confirmed";

type AuthEventOptions = {
  attemptId?: string;
};

type AuthEventDependencies = {
  buildVersion?: string;
  displayMode?: string;
  online?: boolean;
  fetchImpl?: typeof fetch;
  transport?: ApiTransport;
};

function getDefaultDependencies(): AuthEventDependencies | null {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return null;
  }

  return {
    buildVersion: import.meta.env.VITE_APP_VERSION || "dev",
    displayMode: window.matchMedia("(display-mode: standalone)").matches
      ? "standalone"
      : "browser",
    online: navigator.onLine,
  };
}

export async function reportAuthEvent(
  event: AuthClientEventName,
  options: AuthEventOptions = {},
  dependencies?: AuthEventDependencies,
) {
  try {
    const defaults = getDefaultDependencies();
    if (!dependencies?.transport && !dependencies?.fetchImpl && !defaults)
      return;
    const runtime = { ...defaults, ...dependencies };

    const payload = {
      event,
      buildVersion: runtime.buildVersion ?? "dev",
      ...(options.attemptId ? { attemptId: options.attemptId } : {}),
      displayMode: runtime.displayMode ?? "browser",
      online: runtime.online ?? false,
    };

    if (runtime.transport) {
      await authClientEvent(payload, {
        transport: runtime.transport,
        keepalive: true,
        refreshUnauthorized: false,
      });
      return;
    }

    if (!runtime.fetchImpl) return;
    await runtime.fetchImpl("/api/v1/auth/client-event", {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Сбой телеметрии не должен прерывать вход.
  }
}
