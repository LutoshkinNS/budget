import type { z } from "zod";

import { SuccessResponseDTO } from "./generate/model";
import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  createApiHttpError,
  isCancellationError,
} from "./api-error.ts";

declare const __API_BASE_URL__: string;

const BASE_URL = __API_BASE_URL__;
const HTTP_STATUS = {
  unauthorized: 401,
  noContent: 204,
  resetContent: 205,
} as const;
const API_PATH = { authRefresh: "/api/v1/auth/refresh" } as const;
export type ApiRequestOptions = RequestInit & {
  refreshUnauthorized?: boolean;
};

export type ApiTransport = {
  requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>>;
  requestVoid(url: string, options: ApiRequestOptions): Promise<void>;
};

export function createApiTransport(
  fetchImpl: typeof globalThis.fetch,
): ApiTransport {
  let refreshPromise: Promise<void> | null = null;

  async function fetchResponse(
    url: string,
    options: RequestInit,
  ): Promise<Response> {
    try {
      return await fetchImpl(`${BASE_URL}${url}`, {
        ...options,
        credentials: "include",
      });
    } catch (error) {
      if (isCancellationError(error)) {
        throw error;
      }

      throw new ApiError({
        kind: API_ERROR_KIND.network,
        message: API_ERROR_FEEDBACK.request.message,
        statusCode: 0,
      });
    }
  }

  async function refreshAccessToken(): Promise<void> {
    const response = await fetchResponse(API_PATH.authRefresh, {
      method: "POST",
    });

    if (!response.ok) throw await createHttpError(response);

    const body = await parseSuccessJson(response);
    const validation = SuccessResponseDTO.safeParse(body);
    if (!validation.success || !validation.data.success)
      throw invalidResponseError(response.status);
  }

  async function ensureRefresh(): Promise<void> {
    refreshPromise ??= refreshAccessToken().finally(() => {
      refreshPromise = null;
    });
    await refreshPromise;
  }

  async function fetchWithRefresh(
    url: string,
    options: ApiRequestOptions,
  ): Promise<Response> {
    const {
      method = "GET",
      refreshUnauthorized = true,
      ...requestOptions
    } = options;
    const response = await fetchResponse(url, { ...requestOptions, method });

    if (
      !refreshUnauthorized ||
      response.status !== HTTP_STATUS.unauthorized ||
      url === API_PATH.authRefresh
    ) {
      return response;
    }

    try {
      await ensureRefresh();
    } catch (error) {
      if (requestOptions.signal?.aborted) {
        throw getAbortReason(requestOptions.signal);
      }
      throw error;
    }
    if (requestOptions.signal?.aborted) {
      throw getAbortReason(requestOptions.signal);
    }

    return fetchResponse(url, { ...requestOptions, method });
  }

  async function requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>> {
    const response = await fetchWithRefresh(url, options);
    if (!response.ok) throw await createHttpError(response);
    if (isVoidSuccessStatus(response.status))
      throw invalidResponseError(response.status);

    const body = await parseSuccessJson(response);
    const validation = schema.safeParse(body);
    if (!validation.success) throw invalidResponseError(response.status);
    return validation.data;
  }

  async function requestVoid(
    url: string,
    options: ApiRequestOptions,
  ): Promise<void> {
    const response = await fetchWithRefresh(url, options);
    if (!response.ok) throw await createHttpError(response);
    if (!isVoidSuccessStatus(response.status))
      throw invalidResponseError(response.status);
  }

  async function readJsonBody(
    response: Response,
  ): Promise<unknown | undefined> {
    try {
      return await response.json();
    } catch (error) {
      if (isCancellationError(error)) throw error;
      return undefined;
    }
  }

  async function parseSuccessJson(response: Response) {
    const body = await readJsonBody(response);
    if (body !== undefined) return body;
    throw invalidResponseError(response.status);
  }

  async function createHttpError(response: Response): Promise<ApiError> {
    const body = await readJsonBody(response);
    return createApiHttpError(body, response.status);
  }

  function invalidResponseError(statusCode: number): ApiError {
    return new ApiError({
      kind: API_ERROR_KIND.invalidResponse,
      message: API_ERROR_FEEDBACK.invalidResponse.message,
      statusCode,
    });
  }

  return { requestValidated, requestVoid };
}

function isVoidSuccessStatus(status: number): boolean {
  return (
    status === HTTP_STATUS.noContent || status === HTTP_STATUS.resetContent
  );
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}
