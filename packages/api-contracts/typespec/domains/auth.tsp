import "@typespec/http";

using Http;

model LoginRequest {
  @minValue(1)
  id: integer;

  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;

  @minValue(1)
  auth_date: integer;

  hash: string;
}

model TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: integer;
}

model RefreshRequest {
  refreshToken: string;
}

model AccountInfo {
  @minValue(1)
  id: integer;
  name: string;
  initialBalance: float64;
  isOwner: boolean;
}

model UserInfo {
  @minValue(1)
  userId: integer;

  accounts: AccountInfo[];
}

model SuccessResponse {
  success: boolean;
}

enum AuthClientEventName {
  page_loaded,
  widget_script_loaded,
  widget_script_failed,
  auth_callback,
  login_started,
  login_succeeded,
  login_failed,
  session_confirmed,
}

model AuthClientEvent {
  event: AuthClientEventName;
  @maxLength(64)
  buildVersion: string;
  @maxLength(64)
  attemptId?: string;
  @maxLength(16)
  displayMode: string;
  online: boolean;
}

enum AuthDiagnosticEventName {
  diagnostic_events_dropped,
  page_loaded,
  app_resumed,
  auth_status_visible,
  auth_status_hidden,
  auth_check_timeout,
  auth_me_started,
  auth_me_succeeded,
  auth_me_failed,
  auth_refresh_started,
  auth_refresh_succeeded,
  auth_refresh_failed,
  auth_redirect_started,
  auth_logout_started,
  auth_logout_succeeded,
  auth_logout_failed,
  transaction_category_selected,
  transaction_form_opened,
  transaction_request_blocked,
  transaction_request_started,
  transaction_request_succeeded,
  transaction_request_failed,
}

enum AuthDiagnosticVisibility {
  visible,
  hidden,
}

model AuthDiagnosticEvent {
  @format("uuid")
  eventId: string;
  @format("uuid")
  tabId: string;
  @format("uuid")
  pageId: string;
  @minValue(0)
  @maxValue(2147483647)
  sequence: integer;
  @format("date-time")
  occurredAt: string;
  event: AuthDiagnosticEventName;
  @maxLength(64)
  buildVersion: string;
  @maxLength(16)
  displayMode: string;
  online: boolean;
  visibility: AuthDiagnosticVisibility;
  @format("uuid")
  actionId?: string;
  @format("uuid")
  requestId?: string;
  @format("uuid")
  refreshId?: string;
  @minValue(100)
  @maxValue(599)
  status?: integer;
  @minValue(0)
  @maxValue(120000)
  durationMs?: integer;
  reason?: AuthDiagnosticReason;
  @minValue(1)
  @maxValue(200)
  droppedCount?: integer;
}

enum AuthDiagnosticReason {
  user_action,
  unauthorized,
  timeout,
  submitting,
  invalid_input,
  missing_account,
  network,
  cancelled,
  expired,
  invalid,
  missing_cookie,
  unclassified,
}

model AuthDiagnosticBatch {
  @minItems(1)
  @maxItems(20)
  events: AuthDiagnosticEvent[];
}

union AuthClientEventRequest {
  legacy: AuthClientEvent,
  diagnostics: AuthDiagnosticBatch,
}
