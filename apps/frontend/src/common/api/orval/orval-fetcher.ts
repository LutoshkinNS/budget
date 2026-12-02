import type { z } from "zod";

import type { ApiRequestOptions, ApiTransport } from "../api-transport.ts";

type SchemaFetcherOptions<T = unknown> = ApiRequestOptions & {
  schema?: z.ZodType<T>;
  transport?: ApiTransport;
  precondition?: () => boolean;
  responseRefinement?: (response: T) => boolean;
};

const SCHEMA_FETCHER_ERRORS = {
  missingSchema: "schemaFetcher requires an Orval response schema",
  missingTransport: "schemaFetcher requires a root ApiTransport",
  preconditionFailed: "schemaFetcher request precondition failed",
} as const;

export async function schemaFetcher<T = unknown>(
  url: string,
  options?: SchemaFetcherOptions<T>,
): Promise<T> {
  const {
    schema,
    transport,
    precondition,
    responseRefinement,
    ...requestOptions
  } = options ?? {};

  if (!schema) throw new Error(SCHEMA_FETCHER_ERRORS.missingSchema);
  if (!transport) throw new Error(SCHEMA_FETCHER_ERRORS.missingTransport);
  if (precondition && !precondition()) {
    throw new Error(SCHEMA_FETCHER_ERRORS.preconditionFailed);
  }

  const responseSchema = responseRefinement
    ? schema.refine(responseRefinement)
    : schema;

  return transport.requestValidated(url, requestOptions, responseSchema);
}

export async function voidFetcher<T = void>(
  url: string,
  options?: ApiRequestOptions & { transport?: ApiTransport },
): Promise<T | void> {
  const { transport, ...requestOptions } = options ?? {};
  if (!transport) throw new Error(SCHEMA_FETCHER_ERRORS.missingTransport);
  return transport.requestVoid(url, requestOptions);
}
