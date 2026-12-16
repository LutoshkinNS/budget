import { type BrowserContext, expect, type Page } from "@playwright/test";
import { createHash, createHmac } from "node:crypto";

import { test } from "./support/backend-fixture";

const COOKIE = { access: "accessToken", refresh: "refreshToken" } as const;
const PATH = {
  root: "/",
  api: "/api/v1",
  auth: "/api/v1/auth",
  devLogin: "/api/v1/auth/dev-login",
  login: "/api/v1/auth/login",
  refresh: "/api/v1/auth/refresh",
  logout: "/api/v1/auth/logout",
  me: "/api/v1/auth/me",
  accounts: "/api/v1/accounts",
} as const;
const METHOD = { get: "GET", post: "POST" } as const;
const BOT_TOKEN = "budget-e2e-token";

function telegramPayload() {
  const data = {
    id: 1,
    first_name: "Cookie test",
    auth_date: Math.floor(Date.now() / 1000),
  };
  const text = Object.entries(data)
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  return {
    ...data,
    hash: createHmac("sha256", createHash("sha256").update(BOT_TOKEN).digest())
      .update(text)
      .digest("hex"),
  };
}

async function request(
  page: Page,
  url: string,
  method: string = METHOD.get,
  data?: unknown,
) {
  return page.evaluate(
    async ({ url, method, data }) => {
      const response = await fetch(url, {
        method,
        credentials: "include",
        ...(data
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(data),
            }
          : {}),
      });
      return response.status;
    },
    { url, method, data },
  );
}

async function jar(context: BrowserContext) {
  return (await context.cookies())
    .filter((cookie) =>
      Object.values(COOKIE).some((name) => name === cookie.name),
    )
    .map(({ name, path, httpOnly, secure, sameSite }) => ({
      name,
      path,
      httpOnly,
      secure,
      sameSite,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function expectScoped(context: BrowserContext) {
  expect(await jar(context)).toEqual([
    {
      name: COOKIE.access,
      path: PATH.api,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
    {
      name: COOKIE.refresh,
      path: PATH.auth,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

async function legacyAccess(context: BrowserContext, duplicate = false) {
  const access = (await context.cookies()).find(
    (cookie) => cookie.name === COOKIE.access,
  );
  if (!access) throw new Error("Expected access cookie");
  if (!duplicate) await context.clearCookies({ name: COOKIE.access });
  await context.addCookies([{ ...access, path: PATH.root }]);
}

for (const entry of [PATH.devLogin, PATH.login]) {
  test(`real browser scopes and migrates cookies through ${entry}`, async ({
    page,
    context,
    backend,
  }, testInfo) => {
    const evidence: Array<{ path: string; names: string[] }> = [];
    await page.route("https://telegram.org/**", (route) => route.abort());
    await page.route("http://127.0.0.1:3001/api/**", (route) => route.abort());
    await page.goto("/login");
    const signIn = () =>
      request(
        page,
        backend.url + entry,
        entry === PATH.login ? METHOD.post : METHOD.get,
        entry === PATH.login ? telegramPayload() : undefined,
      );
    expect(await signIn()).toBe(200);
    await expectScoped(context);

    const observe = async (url: string, expected: string[]) => {
      const outgoing = page.waitForRequest(url);
      const status = await request(page, url);
      const header = (await (await outgoing).allHeaders()).cookie ?? "";
      const names = header
        .split(";")
        .map((pair) => pair.trim().split("=")[0])
        .filter(Boolean)
        .sort();
      evidence.push({ path: new URL(url).pathname, names });
      expect(names).toEqual(expected);
      return status;
    };
    expect(await observe(backend.url + PATH.accounts, [COOKIE.access])).toBe(
      200,
    );
    expect(
      await observe(backend.url + PATH.me, [COOKIE.access, COOKIE.refresh]),
    ).toBe(200);
    // Cookie привязаны к host, поэтому реальные ресурсы Vite на другом порту проверяют тот же jar.
    const staticUrl = new URL("/src/app/main.tsx", page.url()).href;
    expect(await observe(staticUrl, [])).toBe(200);
    const documentRequest = page.waitForRequest((req) =>
      req.isNavigationRequest(),
    );
    await page.reload();
    expect((await (await documentRequest).allHeaders()).cookie ?? "").toBe("");

    await legacyAccess(context);
    expect(
      (await jar(context)).find((cookie) => cookie.name === COOKIE.access)
        ?.path,
    ).toBe(PATH.root);
    expect(await request(page, backend.url + PATH.refresh, METHOD.post)).toBe(
      200,
    );
    await expectScoped(context);
    expect(await observe(backend.url + PATH.accounts, [COOKIE.access])).toBe(
      200,
    );

    await legacyAccess(context, true);
    expect(await signIn()).toBe(200);
    await expectScoped(context);
    await legacyAccess(context, true);
    expect(await request(page, backend.url + PATH.logout, METHOD.post)).toBe(
      200,
    );
    expect(await jar(context)).toEqual([]);
    expect(await request(page, backend.url + PATH.me)).toBe(401);
    expect(await signIn()).toBe(200);
    await expectScoped(context);
    await testInfo.attach("cookie-path-evidence", {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
  });
}
