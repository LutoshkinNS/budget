import { describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND } from "../../api-error";
import { createApiTransport } from "../../api-transport";
import { SuccessResponseDTO } from "../../generate/model";
import { createAuthRefresh } from "../auth-refresh";

const PATH = {
  resource: "/api/v1/accounts/42/transactions",
  refresh: "/api/v1/auth/refresh",
} as const;
const METHOD = "POST";
const BODY = JSON.stringify({ amount: 25, categoryId: 7 });
const STATUS = {
  ok: 200,
  unauthorized: 401,
  forbidden: 403,
  server: 503,
} as const;
const NETWORK = new TypeError("private-network-error");
const INVALID_REFRESH_BODIES = [{ success: false }, {}, null] as const;

describe("auth refresh policy", () => {
  it.each(INVALID_REFRESH_BODIES)(
    "does not authorize a replay for refresh body %j",
    async (body) => {
      const attempt = vi
        .fn<(url: string, options: RequestInit) => Promise<Response>>()
        .mockResolvedValueOnce(
          Response.json({}, { status: STATUS.unauthorized }),
        )
        .mockResolvedValueOnce(Response.json(body));
      await expect(
        createAuthRefresh(attempt)(PATH.resource, {
          method: METHOD,
          body: BODY,
        }),
      ).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: STATUS.ok,
      });
      expect(attempt.mock.calls.map(([url]) => url)).toEqual([
        PATH.resource,
        PATH.refresh,
      ]);
    },
  );

  it.each([STATUS.forbidden, STATUS.server])(
    "returns HTTP %s without refresh or replay",
    async (status) => {
      const response = Response.json({}, { status });
      const attempt = vi
        .fn<(url: string, options: RequestInit) => Promise<Response>>()
        .mockResolvedValue(response);
      await expect(
        createAuthRefresh(attempt)(PATH.resource, {
          method: METHOD,
          body: BODY,
        }),
      ).resolves.toBe(response);
      expect(attempt).toHaveBeenCalledTimes(1);
    },
  );

  it.each([NETWORK, STATUS.server])(
    "never resends a POST after a non-401 failure: %s",
    async (failure) => {
      const fetchImpl = vi.fn<typeof fetch>();
      if (failure instanceof Error) fetchImpl.mockRejectedValue(failure);
      else fetchImpl.mockResolvedValue(Response.json({}, { status: failure }));
      await expect(
        createApiTransport(fetchImpl).requestValidated(
          PATH.resource,
          { method: METHOD, body: BODY },
          SuccessResponseDTO,
        ),
      ).rejects.toMatchObject({
        kind:
          failure instanceof Error
            ? API_ERROR_KIND.network
            : API_ERROR_KIND.http,
        statusCode: failure instanceof Error ? 0 : failure,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );
});
