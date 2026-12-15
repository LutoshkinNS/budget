import { CancelledError } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { API_ERROR_FEEDBACK, API_ERROR_KIND } from "../../api-error";
import { createHttpClient } from "../http-client";

const BASE_URL = "https://budget.test";
const PATH = "/api/v1/accounts/42/transactions";
const METHOD = "POST";
const BODY = JSON.stringify({ amount: 25, categoryId: 7 });
const CREDENTIALS = "include";
const STATUS = [200, 401, 503] as const;
const ABORT_NAME = "AbortError";

describe("HTTP single attempt", () => {
  it.each(STATUS)(
    "returns unread HTTP %s and preserves native request options",
    async (status) => {
      const response = Response.json({ success: true }, { status });
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response);
      const controller = new AbortController();
      const options = {
        method: METHOD,
        body: BODY,
        headers: new Headers({ Accept: "application/json" }),
        signal: controller.signal,
      };
      await expect(
        createHttpClient(fetchImpl, BASE_URL)(PATH, options),
      ).resolves.toBe(response);
      expect(response.bodyUsed).toBe(false);
      expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${BASE_URL}${PATH}`, {
        ...options,
        credentials: CREDENTIALS,
      });
    },
  );

  it("normalizes a failed POST network attempt without resending the body", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("private-network-error"));
    await expect(
      createHttpClient(fetchImpl, BASE_URL)(PATH, {
        method: METHOD,
        body: BODY,
      }),
    ).rejects.toMatchObject({
      kind: API_ERROR_KIND.network,
      statusCode: 0,
      message: API_ERROR_FEEDBACK.request.message,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([new DOMException("Aborted", ABORT_NAME), new CancelledError()])(
    "preserves cancellation identity: %s",
    async (reason) => {
      const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(reason);
      await expect(
        createHttpClient(fetchImpl, BASE_URL)(PATH, {}),
      ).rejects.toBe(reason);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );
});
