export const AUTH_DIAGNOSTICS_ENABLED_ENV = 'AUTH_DIAGNOSTICS_ENABLED';

export function isAuthDiagnosticsEnabled(
  value = process.env[AUTH_DIAGNOSTICS_ENABLED_ENV]
) {
  return value !== 'false';
}
