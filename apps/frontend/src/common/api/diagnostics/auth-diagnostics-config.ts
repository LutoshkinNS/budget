export const DEFAULT_AUTH_DIAGNOSTICS_ENABLED = true;
export const DISABLED_AUTH_DIAGNOSTICS_ENVIRONMENT_VALUE = "false";

export const AUTH_DIAGNOSTICS_ENVIRONMENT_VARIABLE =
  "AUTH_DIAGNOSTICS_ENABLED" as const;

declare global {
  interface Window {
    __BUDGET_RUNTIME_CONFIG__?: {
      authDiagnosticsEnabled?: boolean;
    };
  }
}

export function isAuthDiagnosticsEnabled(): boolean {
  if (typeof window === "undefined") return DEFAULT_AUTH_DIAGNOSTICS_ENABLED;
  return (
    window.__BUDGET_RUNTIME_CONFIG__?.authDiagnosticsEnabled ??
    DEFAULT_AUTH_DIAGNOSTICS_ENABLED
  );
}
