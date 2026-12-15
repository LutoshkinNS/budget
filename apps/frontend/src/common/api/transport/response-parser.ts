import type { z } from "zod";

import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  createApiHttpError,
  isCancellationError,
} from "../api-error.ts";

const HTTP_STATUS = { noContent: 204, resetContent: 205 } as const;

export async function parseValidatedResponse<S extends z.ZodType>(
  response: Response,
  schema: S,
): Promise<z.output<S>> {
  await checkHttpStatus(response);
  if (isVoidSuccessStatus(response.status)) {
    throw invalidResponseError(response.status);
  }

  const body = await readJsonBody(response);
  if (body === undefined) throw invalidResponseError(response.status);
  const validation = schema.safeParse(body);
  if (!validation.success) throw invalidResponseError(response.status);
  return validation.data;
}

export async function parseVoidResponse(response: Response): Promise<void> {
  await checkHttpStatus(response);
  if (!isVoidSuccessStatus(response.status)) {
    throw invalidResponseError(response.status);
  }
}

async function checkHttpStatus(response: Response): Promise<void> {
  if (response.ok) return;
  const body = await readJsonBody(response);
  throw createApiHttpError(body, response.status);
}

async function readJsonBody(response: Response): Promise<unknown | undefined> {
  try {
    return await response.json();
  } catch (error) {
    if (isCancellationError(error)) throw error;
    return undefined;
  }
}

function invalidResponseError(statusCode: number): ApiError {
  return new ApiError({
    kind: API_ERROR_KIND.invalidResponse,
    message: API_ERROR_FEEDBACK.invalidResponse.message,
    statusCode,
  });
}

function isVoidSuccessStatus(status: number): boolean {
  return (
    status === HTTP_STATUS.noContent || status === HTTP_STATUS.resetContent
  );
}
