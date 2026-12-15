import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  isCancellationError,
} from "../api-error.ts";

export function createHttpClient(
  fetchImpl: typeof globalThis.fetch,
  baseUrl: string,
): (
  url: string,
  options: RequestInit,
  additionalHeaders?: HeadersInit,
) => Promise<Response> {
  return async (url, options, additionalHeaders) => {
    try {
      const headers = mergeHeaders(options.headers, additionalHeaders);
      return await fetchImpl(`${baseUrl}${url}`, {
        ...options,
        ...(headers ? { headers } : {}),
        credentials: "include",
      });
    } catch (error) {
      if (isCancellationError(error)) throw error;
      throw new ApiError({
        kind: API_ERROR_KIND.network,
        message: API_ERROR_FEEDBACK.request.message,
        statusCode: 0,
      });
    }
  };
}

function mergeHeaders(
  existing: HeadersInit | undefined,
  additional: HeadersInit | undefined,
): Headers | undefined {
  if (!additional) return undefined;
  const headers = new Headers(existing);
  try {
    new Headers(additional).forEach((value, name) => {
      if (!headers.has(name)) headers.set(name, value);
    });
  } catch {
    return new Headers(existing);
  }
  return headers;
}
