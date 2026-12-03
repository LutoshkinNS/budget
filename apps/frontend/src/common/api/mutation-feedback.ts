import type { z } from "zod";

import type { ApiError } from "./api-error.ts";

export type MutationErrorHandler = (
  error: ApiError,
  variables: unknown,
) => boolean | void | Promise<boolean | void>;

export function createMutationErrorHandler<T>(
  schema: z.ZodType<T>,
  callback: (error: ApiError, variables: T) => boolean | Promise<boolean>,
): MutationErrorHandler {
  return (error, variables) => {
    const parsed = schema.safeParse(variables);
    if (!parsed.success) return false;
    return callback(error, parsed.data);
  };
}
