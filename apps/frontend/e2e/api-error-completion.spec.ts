import { expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";

import { CategoryDTO, TransactionDTO } from "../src/common/api/generate/model";

import { test } from "./support/backend-fixture";

const paths = {
  categories: "/api/v1/accounts/1/categories",
  transactions: "/api/v1/accounts/1/transactions",
} as const;
const feedback = {
  query: "Не удалось выполнить запрос",
  mutation: "Не удалось выполнить действие",
  uncertain:
    "Сервер вернул некорректный ответ. Изменения могли сохраниться — проверьте актуальные данные перед повтором.",
} as const;

test.use({
  viewport: { width: 1024, height: 900 },
  timezoneId: "Europe/Moscow",
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`real expense create update read and invalid response recovery: ${colorScheme}`, async ({
    page,
    backend,
  }, testInfo) => {
    test.setTimeout(90_000);
    await mkdir(testInfo.outputDir, { recursive: true });
    await page.emulateMedia({ colorScheme });
    expect(
      (await page.request.get(backend.url + "/api/v1/auth/dev-login")).ok(),
    ).toBe(true);
    const categoryResponse = await page.request.post(
      backend.url + paths.categories,
      {
        data: { name: `Приёмка расходы ${colorScheme}`, type: "expense" },
      },
    );
    expect(categoryResponse.ok()).toBe(true);
    const category = CategoryDTO.parse(await categoryResponse.json());
    const requests: Array<{ method: string; path: string; status: number }> =
      [];
    let breakUpdate = false;
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const response = await route.fetch({
        url: backend.url + url.pathname + url.search,
      });
      requests.push({
        method: request.method(),
        path: url.pathname,
        status: response.status(),
      });
      if (
        breakUpdate &&
        request.method() === "PATCH" &&
        url.pathname.startsWith(paths.transactions + "/")
      ) {
        await route.fulfill({ status: 200, json: { invalid: true } });
      } else {
        await route.fulfill({ response });
      }
    });
    await page.goto("/");
    await page.getByRole("button", { name: "7", exact: true }).click();
    await page.getByRole("button", { name: "5", exact: true }).click();
    await page
      .getByPlaceholder("добавить комментарий")
      .fill(`Создано ${colorScheme}`);
    const createdResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === paths.transactions,
    );
    await page
      .getByRole("button", { name: category.name, exact: true })
      .click();
    const transaction = TransactionDTO.parse(
      await (await createdResponse).json(),
    );
    expect(transaction.amount).toBe(75);
    const row = page.getByRole("button", {
      name: new RegExp(category.name + ".*Создано"),
    });
    await expect(row).toContainText("-75 ₽");
    await row.click();
    await expect(
      page.getByRole("heading", { name: "Редактировать операцию" }),
    ).toBeVisible();
    await page.getByLabel("Сумма", { exact: true }).fill("125");
    const beforeInvalid = requests.length;
    const editUrl = page.url();
    breakUpdate = true;
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(
      page.getByText(feedback.uncertain, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Не удалось сохранить операцию. Проверьте данные и повторите попытку.",
        { exact: true },
      ),
    ).toHaveCount(0);
    await expect(
      page.getByText(feedback.mutation, { exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "×", exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByText("Операция сохранена", { exact: true }),
    ).toHaveCount(0);
    expect(page.url()).toBe(editUrl);
    await expect
      .poll(
        () =>
          requests
            .slice(beforeInvalid)
            .filter(
              (request) =>
                request.method === "GET" &&
                request.path === paths.transactions + "/" + transaction.id,
            ).length,
      )
      .toBeGreaterThan(0);
    expect(
      requests
        .slice(beforeInvalid)
        .filter((request) => request.method === "PATCH"),
    ).toHaveLength(1);
    const reconciled = await page.request.get(
      backend.url + paths.transactions + "/" + transaction.id,
    );
    expect(TransactionDTO.parse(await reconciled.json()).amount).toBe(125);
    await page.screenshot({
      path: testInfo.outputPath(`tester-invalid-update-${colorScheme}.png`),
      fullPage: true,
    });
    await page.getByRole("button", { name: "×", exact: true }).click();
    breakUpdate = false;
    await page.getByLabel("Сумма", { exact: true }).fill("150");
    await page
      .getByLabel("Комментарий", { exact: true })
      .fill(`Изменено ${colorScheme}`);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(
      page.getByText("Операция сохранена", { exact: true }),
    ).toBeVisible();
    const stored = await page.request.get(
      backend.url + paths.transactions + "/" + transaction.id,
    );
    expect(TransactionDTO.parse(await stored.json())).toMatchObject({
      amount: 150,
      description: `Изменено ${colorScheme}`,
    });
    await page.goto("/");
    await expect(
      page.getByRole("button", {
        name: new RegExp(category.name + ".*Изменено"),
      }),
    ).toContainText("-150 ₽");
    await page.screenshot({
      path: testInfo.outputPath(`tester-history-${colorScheme}.png`),
      fullPage: true,
    });
    expect(
      requests.filter(
        (request) =>
          request.method === "POST" && request.path === paths.transactions,
      ),
    ).toHaveLength(1);
    await writeFile(
      testInfo.outputPath(`tester-expense-${colorScheme}.json`),
      JSON.stringify(requests, null, 2),
    );
  });

  test(`initial retry background feedback and local category conflict: ${colorScheme}`, async ({
    page,
    backend,
  }, testInfo) => {
    test.setTimeout(90_000);
    await mkdir(testInfo.outputDir, { recursive: true });
    await page.emulateMedia({ colorScheme });
    await page.clock.install();
    expect(
      (await page.request.get(backend.url + "/api/v1/auth/dev-login")).ok(),
    ).toBe(true);
    const name = `Конфликт приёмки ${colorScheme}`;
    expect(
      (
        await page.request.post(backend.url + paths.categories, {
          data: { name, type: "expense" },
        })
      ).ok(),
    ).toBe(true);
    let failExpense = true;
    const requests: Array<{ method: string; path: string; status: number }> =
      [];
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const original = new URL(request.url());
      const url = new URL(original.pathname + original.search, backend.url);
      if (
        failExpense &&
        request.method() === "GET" &&
        original.pathname === paths.categories &&
        original.searchParams.get("type") === "expense"
      )
        url.searchParams.set("type", "invalid-completion");
      const response = await route.fetch({ url: url.toString() });
      requests.push({
        method: request.method(),
        path: original.pathname + original.search,
        status: response.status(),
      });
      await route.fulfill({ response });
    });
    await page.goto("/categories");
    const list = page.getByRole("group", {
      name: "Список категорий",
      exact: true,
    });
    await expect(
      list.getByRole("button", { name: "Повторить", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "×", exact: true }),
    ).toHaveCount(0);
    failExpense = false;
    await list.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(list.getByText(name, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "доходы", exact: true }).click();
    await page.clock.fastForward(61_000);
    failExpense = true;
    await page.getByRole("button", { name: "расходы", exact: true }).click();
    await expect(page.getByText(feedback.query, { exact: true })).toHaveCount(
      1,
    );
    await expect(
      page.getByRole("button", { name: "×", exact: true }),
    ).toHaveCount(1);
    await expect(list.getByText(name, { exact: true })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`tester-query-${colorScheme}.png`),
      fullPage: true,
    });
    failExpense = false;
    await list.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(
      list.getByRole("button", { name: "Повторить", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "×", exact: true }).click();
    await page.getByLabel("Наименование категории", { exact: true }).fill(name);
    await page.getByRole("button", { name: "Создать", exact: true }).click();
    await expect(
      page.getByText("Категория с таким названием уже существует", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "×", exact: true }),
    ).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(`tester-local-conflict-${colorScheme}.png`),
      fullPage: true,
    });
    await writeFile(
      testInfo.outputPath(`tester-query-${colorScheme}.json`),
      JSON.stringify(requests, null, 2),
    );
  });
}
