import { expect, type Page, type Route } from "@playwright/test";

import { CategoryDTO, TransactionDTO } from "../src/common/api/generate/model";

import { test } from "./support/backend-fixture";

const PATHS = {
  me: "/api/v1/auth/me",
  refresh: "/api/v1/auth/refresh",
  events: "/api/v1/auth/client-event",
  transactions: "/api/v1/accounts/1/transactions",
  categories: "/api/v1/accounts/1/categories",
  login: "/api/v1/auth/dev-login",
} as const;

type DiagnosticEvent = Record<string, unknown>;
const pendingProfiles = new Set<Route>();

test.afterEach(async () => {
  await Promise.all(
    [...pendingProfiles].map((route) => route.abort().catch(() => undefined)),
  );
  pendingProfiles.clear();
});

function collectEvents(route: Route, events: DiagnosticEvent[]) {
  if (new URL(route.request().url()).pathname !== PATHS.events) return;
  const payload: unknown = route.request().postDataJSON();
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("events" in payload) ||
    !Array.isArray(payload.events)
  )
    return;
  for (const event of payload.events) {
    if (typeof event === "object" && event !== null) events.push(event);
  }
}

async function resumeWithStaleProfile(page: Page) {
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
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [390, 1280]) {
    test(`saves an expense during a connection check and links category, 401 and refresh: ${colorScheme} ${width}`, async ({
      page,
      backend,
    }, testInfo) => {
      test.setTimeout(60_000);
      await page.clock.install();
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      expect((await page.request.get(backend.url + PATHS.login)).ok()).toBe(
        true,
      );
      const categoryResponse = await page.request.post(
        backend.url + PATHS.categories,
        {
          data: {
            name: `Диагностика ${colorScheme} ${width}`,
            type: "expense",
          },
        },
      );
      expect(categoryResponse.ok()).toBe(true);
      const category = CategoryDTO.parse(await categoryResponse.json());
      const events: DiagnosticEvent[] = [];
      let delayProfile = false;
      let expenseAttempts = 0;
      let refreshes = 0;
      await page.route("https://telegram.org/**", (route) => route.abort());
      await page.route("**/api/v1/**", async (route) => {
        collectEvents(route, events);
        const { pathname, search } = new URL(route.request().url());
        if (pathname === PATHS.me && delayProfile) {
          pendingProfiles.add(route);
          return;
        }
        if (pathname === PATHS.refresh) refreshes++;
        if (
          pathname === PATHS.transactions &&
          route.request().method() === "POST" &&
          ++expenseAttempts === 1
        ) {
          await route.fulfill({
            status: 401,
            json: {
              statusCode: 401,
              code: "UNAUTHORIZED",
              message: "Требуется вход",
            },
          });
          return;
        }
        const response = await route.fetch({
          url: backend.url + pathname + search,
        });
        await route.fulfill({ response });
      });
      await page.goto("/");
      const choose = page.getByRole("button", {
        name: category.name,
        exact: true,
      });
      await expect(choose).toBeVisible({ timeout: 30_000 });
      await page
        .getByPlaceholder("добавить комментарий")
        .fill("PRIVATE_EXPENSE_MARKER");
      await page.getByRole("button", { name: "7", exact: true }).click();
      const comment = page.getByPlaceholder("добавить комментарий");
      await comment.focus();
      const geometry = async () => ({
        comment: await comment.boundingBox(),
        category: await choose.boundingBox(),
      });
      const initialGeometry = await geometry();
      expect(initialGeometry.comment).not.toBeNull();
      expect(initialGeometry.category).not.toBeNull();
      delayProfile = true;
      await resumeWithStaleProfile(page);
      await expect.poll(() => pendingProfiles.size).toBeGreaterThan(0);
      await page.clock.fastForward(501);
      await expect(
        page.getByRole("status", { name: "Проверяем соединение" }),
      ).toBeVisible();
      expect(await geometry()).toEqual(initialGeometry);
      await expect(comment).toHaveValue("PRIVATE_EXPENSE_MARKER");
      await expect(comment).toBeFocused();
      await expect(choose).toBeEnabled();
      const created = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === PATHS.transactions &&
          response.request().method() === "POST" &&
          response.status() === 200,
      );
      await choose.click();
      const transaction = TransactionDTO.parse(await (await created).json());
      expect(transaction).toMatchObject({
        amount: 7,
        description: "PRIVATE_EXPENSE_MARKER",
      });
      expect(expenseAttempts).toBe(2);
      expect(refreshes).toBe(1);
      await expect(page.getByPlaceholder("добавить комментарий")).toHaveValue(
        "",
      );
      await expect
        .poll(() =>
          events.some(
            (event) => event.event === "transaction_request_succeeded",
          ),
        )
        .toBe(true);
      const selected = events.find(
        (event) => event.event === "transaction_category_selected",
      );
      const failed = events.find(
        (event) => event.event === "transaction_request_failed",
      );
      const succeeded = events.find(
        (event) => event.event === "transaction_request_succeeded",
      );
      const refresh = events.find(
        (event) => event.event === "auth_refresh_started",
      );
      expect(selected?.actionId).toEqual(expect.any(String));
      expect(failed).toMatchObject({
        actionId: selected?.actionId,
        status: 401,
      });
      expect(succeeded).toMatchObject({
        actionId: selected?.actionId,
        refreshId: refresh?.refreshId,
        status: 200,
      });
      expect(succeeded?.requestId).not.toBe(failed?.requestId);
      expect(
        events.some((event) => event.event === "auth_redirect_started"),
      ).toBe(false);
      expect(JSON.stringify(events)).not.toContain("PRIVATE_EXPENSE_MARKER");
      await page.screenshot({
        path: testInfo.outputPath(`connection-${colorScheme}-${width}.png`),
      });
      const beforeHiddenGeometry = await geometry();
      const heldProfile = [...pendingProfiles].at(-1);
      if (!heldProfile) throw new Error("Expected a held background profile");
      delayProfile = false;
      const profileResponse = await heldProfile.fetch({
        url: backend.url + PATHS.me,
      });
      await heldProfile.fulfill({ response: profileResponse });
      pendingProfiles.delete(heldProfile);
      await expect(
        page.getByRole("status", { name: "Проверяем соединение" }),
      ).toBeHidden();
      await expect(
        page.getByRole("status", { name: "Соединение восстановлено" }),
      ).toBeVisible();
      await page.clock.fastForward(2_001);
      await expect(
        page.getByRole("status", { name: "Соединение восстановлено" }),
      ).toBeHidden();
      expect(await geometry()).toEqual(beforeHiddenGeometry);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "onLine", {
          configurable: true,
          value: false,
        });
        window.dispatchEvent(new Event("offline"));
      });
      const connection = page.getByRole("button", {
        name: "Проверить соединение",
      });
      await connection.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: "Повторить", exact: true }),
      ).toBeVisible();
      await page.clock.fastForward(5_001);
      await expect(
        page.getByRole("button", { name: "Повторить", exact: true }),
      ).toBeHidden();
      await connection.click({ position: { x: 2, y: 2 } });
      await expect(
        page.getByRole("button", { name: "Повторить", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(
          `connection-failure-${colorScheme}-${width}.png`,
        ),
        animations: "disabled",
      });
      await testInfo.attach("browser-events", {
        body: JSON.stringify(events, null, 2),
        contentType: "application/json",
      });
    });
  }
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`keeps a slow reloaded session and distinguishes final rejection: ${colorScheme}`, async ({
    page,
    backend,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.clock.install();
    await page.emulateMedia({ colorScheme });
    expect((await page.request.get(backend.url + PATHS.login)).ok()).toBe(true);
    const events: DiagnosticEvent[] = [];
    const heldProfiles: Route[] = [];
    let delayProfile = false;
    await page.route("https://telegram.org/**", (route) => route.abort());
    await page.route("**/api/v1/**", async (route) => {
      collectEvents(route, events);
      const { pathname, search } = new URL(route.request().url());
      if (pathname === PATHS.me && delayProfile) {
        pendingProfiles.add(route);
        heldProfiles.push(route);
        return;
      }
      const response = await route.fetch({
        url: backend.url + pathname + search,
      });
      await route.fulfill({ response });
    });
    await page.goto("/settings");
    await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
    delayProfile = true;
    await resumeWithStaleProfile(page);
    await expect.poll(() => pendingProfiles.size).toBeGreaterThan(0);
    await page.clock.fastForward(501);
    await expect(
      page.getByRole("status", { name: "Проверяем соединение" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Выйти" })).toBeEnabled();
    const beforeReload = heldProfiles.length;
    await page.reload();
    await expect.poll(() => heldProfiles.length).toBeGreaterThan(beforeReload);
    await page.clock.fastForward(12_001);
    await expect(page).toHaveURL("/settings");
    await expect(
      page.getByRole("button", { name: "Повторить", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".budget-loader")).toBeHidden();
    await expect(page.getByRole("button", { name: "Выйти" })).toHaveCount(0);
    await expect
      .poll(() => events.some((event) => event.event === "auth_check_timeout"))
      .toBe(true);
    expect(
      events.some((event) => event.event === "auth_redirect_started"),
    ).toBe(false);
    await page.screenshot({
      path: testInfo.outputPath(`auth-slow-${colorScheme}.png`),
    });

    const activeProfile = heldProfiles.at(-1);
    if (!activeProfile) throw new Error("Expected a held profile after reload");
    delayProfile = false;
    const response = await activeProfile.fetch({ url: backend.url + PATHS.me });
    expect(response.ok()).toBe(true);
    await activeProfile.fulfill({ response });
    pendingProfiles.delete(activeProfile);
    await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
    await expect(page).toHaveURL("/settings");
    expect(
      events.some((event) => event.event === "auth_redirect_started"),
    ).toBe(false);
    const slowEpisode = events.slice();

    await page.context().clearCookies();
    events.length = 0;
    await page.goto("/settings");
    await expect(page).toHaveURL("/login");
    await expect
      .poll(
        () =>
          events.filter(
            (event) =>
              event.event === "auth_redirect_started" &&
              event.reason === "unauthorized",
          ).length,
      )
      .toBe(1);
    expect(events.some((event) => event.event === "auth_check_timeout")).toBe(
      false,
    );
    await testInfo.attach("slow-episode", {
      body: JSON.stringify(slowEpisode, null, 2),
      contentType: "application/json",
    });
    await testInfo.attach("unauthorized-episode", {
      body: JSON.stringify(events, null, 2),
      contentType: "application/json",
    });
  });
}
