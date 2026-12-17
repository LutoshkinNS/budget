import { expect } from "@playwright/test";

import {
  AUTH_DIAGNOSTICS_ENVIRONMENT_VARIABLE,
  DISABLED_AUTH_DIAGNOSTICS_ENVIRONMENT_VALUE,
} from "../src/common/api/diagnostics/auth-diagnostics-config";

import { test } from "./support/backend-fixture";

test("logs in to Settings and completes a real logout", async ({
  page,
  backend,
}, testInfo) => {
  const events: Array<Record<string, unknown>> = [];
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.route("**/api/v1/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === "/api/v1/auth/client-event") {
      const payload: unknown = route.request().postDataJSON();
      if (
        typeof payload === "object" &&
        payload !== null &&
        "events" in payload &&
        Array.isArray(payload.events)
      ) {
        for (const event of payload.events) {
          if (typeof event === "object" && event !== null) events.push(event);
        }
      }
    }
    const response = await route.fetch({
      url: backend.url + pathname + search,
    });
    await route.fulfill({ response });
  });

  await page.goto("/login");
  const loginResult = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/auth/dev-login",
  );
  await page.getByRole("button", { name: "Dev login" }).click();
  expect((await loginResult).ok()).toBe(true);
  await expect(page).toHaveURL("/");

  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
  const logoutResult = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/logout" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Выйти" }).click();
  expect((await logoutResult).ok()).toBe(true);
  await expect(page).toHaveURL("/login");
  await expect
    .poll(() =>
      events.some(
        (event) =>
          event.event === "auth_redirect_started" &&
          event.reason === "user_action",
      ),
    )
    .toBe(true);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "auth_logout_started",
        requestId: expect.any(String),
      }),
      expect.objectContaining({
        event: "auth_logout_succeeded",
        status: 200,
        durationMs: expect.any(Number),
      }),
    ]),
  );

  await page.goto("/settings");
  await expect(page).toHaveURL("/login");
  await expect(page.getByRole("button", { name: "Выйти" })).toHaveCount(0);
  await testInfo.attach("logout-browser-events", {
    body: JSON.stringify(events, null, 2),
    contentType: "application/json",
  });
});

test("recovers a slow profile with diagnostics disabled", async ({
  page,
  backend,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.clock.install();
  test.skip(
    process.env[AUTH_DIAGNOSTICS_ENVIRONMENT_VARIABLE] !==
      DISABLED_AUTH_DIAGNOSTICS_ENVIRONMENT_VALUE,
    "Requires frontend and backend started with diagnostics disabled",
  );
  expect(
    (await page.request.get(backend.url + "/api/v1/auth/dev-login")).ok(),
  ).toBe(true);
  const profiles: import("@playwright/test").Route[] = [];
  let delayProfiles = true;
  let diagnosticPosts = 0;
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.route("**/api/v1/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === "/api/v1/auth/client-event") diagnosticPosts++;
    if (pathname === "/api/v1/auth/me" && delayProfiles) {
      profiles.push(route);
      return;
    }
    const response = await route.fetch({
      url: backend.url + pathname + search,
    });
    await route.fulfill({ response });
  });
  try {
    await page.goto("/settings");
    await expect.poll(() => profiles.length).toBeGreaterThan(0);
    await page.clock.fastForward(12_001);
    await expect(
      page.getByRole("button", { name: "Повторить", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".budget-loader")).toBeHidden();
    await expect(page).toHaveURL("/settings");
    const profile = profiles.at(-1);
    if (!profile) throw new Error("Expected a held profile");
    delayProfiles = false;
    const response = await profile.fetch({
      url: backend.url + "/api/v1/auth/me",
    });
    await profile.fulfill({ response });
    await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
    profiles.length = 0;
    delayProfiles = true;
    await page.clock.fastForward(61_000);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      window.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => profiles.length).toBe(1);
    await page.clock.fastForward(501);
    await expect(
      page.getByRole("status", { name: "Проверяем соединение" }),
    ).toBeVisible();
    const backgroundProfile = profiles.at(-1);
    if (!backgroundProfile) throw new Error("Expected a background profile");
    delayProfiles = false;
    await backgroundProfile.fulfill({
      response: await backgroundProfile.fetch({
        url: backend.url + "/api/v1/auth/me",
      }),
    });
    await expect(
      page.getByRole("status", { name: "Соединение восстановлено" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Выйти" }).click();
    await expect(page).toHaveURL("/login");
    await page.clock.fastForward(2_000);
    expect(diagnosticPosts).toBe(0);
    await page.screenshot({
      path: testInfo.outputPath("auth-diagnostics-disabled.png"),
    });
  } finally {
    await Promise.all(
      profiles.map((profile) => profile.abort().catch(() => undefined)),
    );
  }
});
