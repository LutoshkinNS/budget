import { CancelledError, type QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "../api-error";
import { createAppQueryClient } from "../app-query";

import { deferred } from "./deferred";

const failure = new ApiError({
  kind: API_ERROR_KIND.http,
  statusCode: 409,
  message: "Действие отклонено",
});
const notify = vi.fn();
let client: QueryClient;

beforeEach(() => {
  notify.mockReset();
  client = createAppQueryClient(notify);
});
afterEach(() => client.clear());

describe("mutation cache feedback", () => {
  it.each([new CancelledError(), new DOMException("Stopped", "AbortError")])(
    "does not notify or invoke local handling for cancellation %s",
    async (error) => {
      const handleError = vi.fn(() => true);
      const mutation = client.getMutationCache().build(client, {
        mutationFn: () => Promise.reject(error),
        meta: { handleError },
      });
      await expect(mutation.execute(undefined)).rejects.toBe(error);
      expect(notify).not.toHaveBeenCalled();
      expect(handleError).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, { localFeedback: true }])(
    "reports a rejected invocation once despite ordinary onError and meta %s",
    async (meta) => {
      const onError = vi.fn();
      const onSuccess = vi.fn();
      const mutationFn = vi.fn(() => Promise.reject(failure));
      const mutation = client.getMutationCache().build(client, {
        mutationFn,
        onError,
        onSuccess,
        ...(meta && { meta }),
      });
      await expect(mutation.execute(undefined)).rejects.toBe(failure);
      expect(notify).toHaveBeenCalledExactlyOnceWith(failure);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onSuccess).not.toHaveBeenCalled();
      expect(mutationFn).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, undefined, "throw", "reject"] as const)(
    "falls back when handleError returns %s and preserves the original rejection",
    async (outcome) => {
      const handleError = vi.fn(() => {
        if (outcome === "throw") throw new Error("Local callback failed");
        if (outcome === "reject")
          return Promise.reject(new Error("Async local callback failed"));
        return outcome;
      });
      const variables = { accountId: 42, name: "Категория" };
      const mutation = client.getMutationCache().build(client, {
        mutationFn: async (_variables: typeof variables) => {
          throw failure;
        },
        meta: { handleError },
      });
      await expect(mutation.execute(variables)).rejects.toBe(failure);
      expect(handleError).toHaveBeenCalledExactlyOnceWith(failure, variables);
      expect(notify).toHaveBeenCalledExactlyOnceWith(failure);
    },
  );

  it("awaits local acceptance before suppressing fallback and running ordinary onError", async () => {
    const acceptance = deferred<boolean>();
    const entered = deferred<void>();
    const onError = vi.fn();
    const handleError = vi.fn(() => {
      entered.resolve();
      return acceptance.promise;
    });
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => Promise.reject(failure),
      meta: { handleError },
      onError,
    });
    const rejected = expect(mutation.execute(undefined)).rejects.toBe(failure);
    await entered.promise;
    expect(notify).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    acceptance.resolve(true);
    await rejected;
    expect(onError).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not mark a shared error as handled across overlapping invocations", async () => {
    const oldest = deferred<boolean>();
    const entered = deferred<void>();
    const handleError = vi.fn((_error: ApiError, variables: unknown) => {
      if (variables === 1) {
        entered.resolve();
        return oldest.promise;
      }
      return false;
    });
    const options = {
      mutationFn: async (_variables: number) => {
        throw failure;
      },
      meta: { handleError },
    };
    const first = client.getMutationCache().build(client, options);
    const second = client.getMutationCache().build(client, options);
    const firstRejection = expect(first.execute(1)).rejects.toBe(failure);
    await entered.promise;
    await expect(second.execute(2)).rejects.toBe(failure);
    expect(notify).toHaveBeenCalledExactlyOnceWith(failure);
    oldest.resolve(true);
    await firstRejection;
    expect(notify).toHaveBeenCalledTimes(1);
    expect(handleError).toHaveBeenCalledTimes(2);
    const third = client.getMutationCache().build(client, options);
    await expect(third.execute(3)).rejects.toBe(failure);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
