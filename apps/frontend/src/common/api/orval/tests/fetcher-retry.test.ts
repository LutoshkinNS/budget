import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApiTransport } from "../../api-transport.ts";
import { schemaFetcher } from "../orval-fetcher.ts";

const PATH = {
  refresh: "/api/v1/auth/refresh",
  transactions: "/api/v1/accounts/42/transactions?from=2026-10-01",
} as const;
const transactionListSchema = z.array(z.object({ id: z.number() }));

describe("schemaFetcher 401 retry", () => {
  it("retries the original account-scoped URL after a delayed refresh", async () => {
    const calls: string[] = [];
    let resolveRefresh: ((response: Response) => void) | undefined;
    const transport = createApiTransport(
      vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        calls.push(url);

        if (url === PATH.refresh) {
          return new Promise<Response>((resolve) => {
            resolveRefresh = resolve;
          });
        }

        const attempts = calls.filter((call) => call === url).length;
        if (attempts === 1) {
          return Response.json({ statusCode: 401 }, { status: 401 });
        }
        return Response.json([{ id: 1 }]);
      }),
    );

    const pending = schemaFetcher(PATH.transactions, {
      schema: transactionListSchema,
      transport,
    });
    await vi.waitFor(() => expect(calls).toContain(PATH.refresh));

    resolveRefresh?.(Response.json({ success: true }));
    expect(await pending).toEqual([{ id: 1 }]);

    expect(calls).toEqual([PATH.transactions, PATH.refresh, PATH.transactions]);
  });
});
