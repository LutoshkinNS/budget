import type { ApiTransportObserver } from "../api-transport.ts";

import { createAuthDiagnosticObserver } from "./auth-diagnostic-observer.ts";
import { isAuthDiagnosticsEnabled } from "./auth-diagnostics-config.ts";

export function createAuthDiagnostics(
  enabled = isAuthDiagnosticsEnabled(),
): ApiTransportObserver | undefined {
  return enabled ? createAuthDiagnosticObserver() : undefined;
}
