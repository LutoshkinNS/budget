import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { API_ERROR_KIND, ApiError } from "../api-error";
import { createMutationErrorHandler } from "../mutation-feedback";

const variablesSchema = z.object({
  accountId: z.number(),
  invocationId: z.number(),
});
const failure = new ApiError({
  kind: API_ERROR_KIND.http,
  statusCode: 409,
  message: "Конфликт",
});

describe("typed local mutation error handler", () => {
  it.each([
    undefined,
    null,
    42,
    {},
    { accountId: "42", invocationId: 1 },
    { accountId: 42 },
  ])(
    "declines invalid invocation variables %s without touching local state",
    async (variables) => {
      const callback = vi.fn(() => true);
      const handler = createMutationErrorHandler(variablesSchema, callback);
      expect(await handler(failure, variables)).toBe(false);
      expect(callback).not.toHaveBeenCalled();
    },
  );

  it("passes schema output to a typed async callback and preserves its acceptance", async () => {
    const schema = variablesSchema.transform((variables) => ({
      ...variables,
      owner: String(variables.invocationId),
    }));
    const callback = vi.fn(
      async (_error: ApiError, variables: z.output<typeof schema>) =>
        variables.owner === "2",
    );
    const handler = createMutationErrorHandler(schema, callback);
    expect(await handler(failure, { accountId: 42, invocationId: 2 })).toBe(
      true,
    );
    expect(callback).toHaveBeenCalledExactlyOnceWith(failure, {
      accountId: 42,
      invocationId: 2,
      owner: "2",
    });
    expect(await handler(failure, { accountId: 42, invocationId: 1 })).toBe(
      false,
    );
  });
});
