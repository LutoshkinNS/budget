import { expect } from "@playwright/test";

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
