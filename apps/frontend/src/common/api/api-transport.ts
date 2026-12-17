import { createAuthRefresh } from "./transport/auth-refresh.ts";
import { createHttpClient } from "./transport/http-client.ts";
import {
  parseValidatedResponse,
  parseVoidResponse,
} from "./transport/response-parser.ts";
import type {
  ApiTransport,
  ApiTransportObserver,
  RefreshLifecycle,
} from "./transport/types.ts";

export type {
  ApiRequestContext,
  ApiRequestObservation,
  ApiRequestOptions,
  ApiRequestOutcome,
  ApiTransport,
  ApiTransportObserver,
} from "./transport/types.ts";

declare const __API_BASE_URL__: string;

export function createApiTransport(
  fetchImpl: typeof globalThis.fetch,
  observer?: ApiTransportObserver,
  getSessionToken?: () => object,
  lifecycle?: RefreshLifecycle,
): ApiTransport {
  const httpClient = createHttpClient(fetchImpl, __API_BASE_URL__);
  const fetchWithRefresh = createAuthRefresh(
    httpClient,
    observer,
    getSessionToken,
    lifecycle,
  );

  return {
    async requestValidated(url, options, schema) {
      return parseValidatedResponse(
        await fetchWithRefresh(url, options),
        schema,
      );
    },
    async requestVoid(url, options) {
      await parseVoidResponse(await fetchWithRefresh(url, options));
    },
  };
}
