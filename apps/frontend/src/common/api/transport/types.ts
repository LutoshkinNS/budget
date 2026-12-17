import type { z } from "zod";

export type ApiRequestContext = object;

export type RefreshLifecycle = {
  start(session: object): void;
  finish(session: object, success: boolean): void;
};

export type ApiRequestObservation = {
  url: string;
  method: string;
  requestContext?: ApiRequestContext;
  refreshContext?: object;
};

export const API_REQUEST_FAILURE_REASON = {
  cancelled: "cancelled",
  network: "network",
} as const;

export type ApiRequestOutcome = {
  status: number;
  durationMs: number;
  reason?: (typeof API_REQUEST_FAILURE_REASON)[keyof typeof API_REQUEST_FAILURE_REASON];
};

export type ApiTransportObserver = {
  onRequestStarted?(request: ApiRequestObservation): HeadersInit | undefined;
  onRequestCompleted?(
    request: ApiRequestObservation,
    outcome: ApiRequestOutcome,
  ): void;
  onRefreshStarted?(refreshContext: object): void;
  onRequestJoinedRefresh?(
    request: ApiRequestObservation,
    refreshContext: object,
  ): void;
};

export type ApiRequestOptions = RequestInit & {
  refreshUnauthorized?: boolean;
  requestContext?: ApiRequestContext;
};

export type ApiTransport = {
  requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>>;
  requestVoid(url: string, options: ApiRequestOptions): Promise<void>;
};
