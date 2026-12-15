import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { API_ERROR_KIND } from "../../api-error";
import { parseValidatedResponse, parseVoidResponse } from "../response-parser";

const STATUS = {
  ok: 200,
  created: 201,
  noContent: 204,
  resetContent: 205,
  notModified: 304,
  forbidden: 403,
} as const;
const VOID_STATUSES = [STATUS.noContent, STATUS.resetContent] as const;
const ABORT_NAME = "AbortError";

describe("response parser boundary", () => {
  it("reads JSON once and applies the supplied refinement and output transform", async () => {
    const refinement = vi.fn((value: number) => value > 0);
    const schema = z
      .object({ amount: z.number().refine(refinement) })
      .transform(({ amount }) => String(amount));
    const response = Response.json({ amount: 25 });
    const read = vi.spyOn(response, "json");
    await expect(parseValidatedResponse(response, schema)).resolves.toBe("25");
    expect(read).toHaveBeenCalledTimes(1);
    expect(refinement).toHaveBeenCalledExactlyOnceWith(25);
    await expect(
      parseValidatedResponse(Response.json({ amount: 0 }), schema),
    ).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: STATUS.ok,
    });
  });

  it("accepts schema-owned null and keeps the actual status for malformed JSON", async () => {
    await expect(
      parseValidatedResponse(Response.json(null), z.null()),
    ).resolves.toBeNull();
    await expect(
      parseValidatedResponse(
        new Response("{", { status: STATUS.created }),
        z.unknown(),
      ),
    ).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: STATUS.created,
    });
  });

  it.each(VOID_STATUSES)(
    "accepts only void HTTP %s without reading the body",
    async (status) => {
      const response = new Response(null, { status });
      const read = vi.spyOn(response, "json");
      await expect(parseVoidResponse(response)).resolves.toBeUndefined();
      await expect(
        parseValidatedResponse(response, z.unknown()),
      ).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: status,
      });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("rejects 200 as void and 304 as an HTTP error", async () => {
    await expect(parseVoidResponse(Response.json({}))).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: STATUS.ok,
    });
    await expect(
      parseValidatedResponse(
        new Response(null, { status: STATUS.notModified }),
        z.unknown(),
      ),
    ).rejects.toMatchObject({
      kind: API_ERROR_KIND.http,
      statusCode: STATUS.notModified,
    });
  });

  it.each([STATUS.ok, STATUS.forbidden])(
    "preserves cancellation while reading HTTP %s",
    async (status) => {
      const response = Response.json({}, { status });
      const reason = new DOMException("Aborted", ABORT_NAME);
      const read = vi.spyOn(response, "json").mockRejectedValue(reason);
      await expect(parseValidatedResponse(response, z.unknown())).rejects.toBe(
        reason,
      );
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
});
