import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { API_ERROR_FEEDBACK, API_ERROR_KIND, ApiError } from "../api-error";
import { createApiRuntime } from "../api-runtime";
import { getCategoriesListUrl } from "../generate/categories/categories.gen";
import { CategoriesListResponse } from "../generate/categories/categories.zod.gen";
import { getTransactionsDeleteUrl } from "../generate/transactions/transactions.gen";

const ID = { account: 42, transaction: 7 } as const;
const PATH = {
  categories: getCategoriesListUrl(ID.account),
  transaction: getTransactionsDeleteUrl(ID.account, ID.transaction),
  nullable: "/test/nullable-response",
} as const;
const METHOD = { get: "GET", delete: "DELETE" } as const;
const OPERATION = {
  categories: "categoriesList",
  unknown: "unknown-operation",
} as const;
const STATUS = {
  ok: 200,
  created: 201,
  accepted: 202,
  noContent: 204,
  resetContent: 205,
  notModified: 304,
} as const;
const NO_CONTENT_STATUSES = [STATUS.noContent, STATUS.resetContent] as const;
const runtimes: ReturnType<typeof createApiRuntime>[] = [];

afterEach(() => {
  runtimes.splice(0).forEach((runtime) => runtime.dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(response: Response) {
  const runtime = createApiRuntime({
    fetch: vi.fn<typeof fetch>(async () => response),
    notifyError: vi.fn(),
  });
  runtimes.push(runtime);
  return runtime.transport;
}

describe("schema-validated JSON contract", () => {
  it("accepts an empty array from the existing categories endpoint", async () => {
    const transport = mount(Response.json([], { status: STATUS.ok }));
    await expect(
      transport.requestValidated(
        PATH.categories,
        { method: METHOD.get, operation: OPERATION.categories },
        CategoriesListResponse,
      ),
    ).resolves.toEqual([]);
  });

  it("accepts null when the endpoint-owned schema permits it", async () => {
    const transport = mount(Response.json(null, { status: STATUS.ok }));
    await expect(
      transport.requestValidated(
        PATH.nullable,
        { method: METHOD.get, operation: OPERATION.unknown },
        z.null(),
      ),
    ).resolves.toBeNull();
  });

  it.each([
    {
      name: "invalid JSON",
      status: STATUS.created,
      body: '{"private-unfinished":',
    },
    {
      name: "schema mismatch",
      status: STATUS.accepted,
      body: JSON.stringify({ categories: [] }),
    },
  ])(
    "rejects $name with the original successful status",
    async ({ status, body }) => {
      const transport = mount(new Response(body, { status }));
      const request = transport.requestValidated(
        PATH.categories,
        { method: METHOD.get, operation: OPERATION.categories },
        CategoriesListResponse,
      );
      await expect(request).rejects.toBeInstanceOf(ApiError);
      await expect(request).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: status,
        message: API_ERROR_FEEDBACK.invalidResponse.message,
      });
    },
  );

  it.each(NO_CONTENT_STATUSES)(
    "rejects HTTP%s when the JSON endpoint requires a body",
    async (status) => {
      const transport = mount(new Response(null, { status }));
      const request = transport.requestValidated(
        PATH.categories,
        { method: METHOD.get, operation: OPERATION.categories },
        CategoriesListResponse,
      );
      await expect(request).rejects.toBeInstanceOf(ApiError);
      await expect(request).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: status,
      });
    },
  );
});

describe("explicit void contract", () => {
  it.each(NO_CONTENT_STATUSES)(
    "accepts HTTP%s for the existing delete URL without reading a body",
    async (status) => {
      const response = new Response(null, { status });
      const readText = vi.spyOn(response, "text");
      const readJson = vi.spyOn(response, "json");
      const transport = mount(response);
      await expect(
        transport.requestVoid(PATH.transaction, {
          method: METHOD.delete,
          operation: OPERATION.unknown,
        }),
      ).resolves.toBeUndefined();
      expect(readText).not.toHaveBeenCalled();
      expect(readJson).not.toHaveBeenCalled();
    },
  );

  it("rejects a body-bearing HTTP200 instead of accepting it as void", async () => {
    const transport = mount(
      Response.json({ success: true }, { status: STATUS.ok }),
    );
    const request = transport.requestVoid(PATH.transaction, {
      method: METHOD.delete,
      operation: OPERATION.unknown,
    });
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: STATUS.ok,
    });
  });

  it("rejects HTTP304 as an HTTP error with its actual status", async () => {
    const transport = mount(new Response(null, { status: STATUS.notModified }));
    const request = transport.requestVoid(PATH.transaction, {
      method: METHOD.delete,
      operation: OPERATION.unknown,
    });
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      kind: API_ERROR_KIND.http,
      statusCode: STATUS.notModified,
    });
  });
});
