import { expect } from "@playwright/test";

import { API_ERROR_FEEDBACK } from "../src/common/api/api-error";
import { CategoryDTO, TransactionDTO } from "../src/common/api/generate/model";

import { test } from "./support/backend-fixture";

const paths = {
  categories: "/api/v1/accounts/1/categories",
  transactions: "/api/v1/accounts/1/transactions",
} as const;
const methods = { delete: "DELETE" } as const;
const failureStatus = 500;
const successStatus = 204;
const successFeedback = "Операция удалена";

test.use({
  viewport: { width: 1024, height: 900 },
  timezoneId: "Europe/Moscow",
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`failed transaction deletion can be retried without a page error: ${colorScheme}`, async ({
    page,
    backend,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    await page.emulateMedia({ colorScheme });
    expect(
      (await page.request.get(backend.url + "/api/v1/auth/dev-login")).ok(),
    ).toBe(true);
    const categoryResponse = await page.request.post(
      backend.url + paths.categories,
      {
        data: { name: `Удаление ${colorScheme}`, type: "expense" },
      },
    );
    expect(categoryResponse.ok()).toBe(true);
    const category = CategoryDTO.parse(await categoryResponse.json());
    const description = `Повтор удаления ${colorScheme}`;
    const createdResponse = await page.request.post(
      backend.url + paths.transactions,
      {
        data: {
          type: category.type,
          amount: 25,
          categoryId: category.id,
          date: new Date().toISOString(),
          description,
        },
      },
    );
    expect(createdResponse.ok()).toBe(true);
    const transaction = TransactionDTO.parse(await createdResponse.json());
    const transactionPath = `${paths.transactions}/${transaction.id}`;
    let deleteRequests = 0;
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        request.method() === methods.delete &&
        url.pathname === transactionPath
      ) {
        deleteRequests += 1;
        if (deleteRequests === 1) {
          await route.fulfill({
            status: failureStatus,
            json: {
              statusCode: failureStatus,
              message: API_ERROR_FEEDBACK.request.message,
            },
          });
          return;
        }
      }
      const response = await route.fetch({
        url: backend.url + url.pathname + url.search,
      });
      await route.fulfill({ response });
    });

    await page.goto("/");
    const row = page.getByRole("button", {
      name: new RegExp(category.name + ".*" + description),
    });
    await expect(row).toBeVisible({ timeout: 20_000 });
    const remove = row
      .locator("..")
      .getByRole("button", { name: "Удалить расход", exact: true });
    await remove.click();
    await expect(
      page.getByText(API_ERROR_FEEDBACK.action.title, { exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByText(API_ERROR_FEEDBACK.request.message, { exact: true }),
    ).toHaveCount(1);
    await expect(row).toBeVisible();
    await expect(row).toBeEnabled();
    await expect(remove).toBeEnabled();
    await expect(
      page.getByRole("status", { name: "Удаляем операцию", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText(successFeedback, { exact: true })).toHaveCount(
      0,
    );
    expect(deleteRequests).toBe(1);
    expect((await page.request.get(backend.url + transactionPath)).ok()).toBe(
      true,
    );

    const deletedResponse = page.waitForResponse(
      (response) =>
        response.request().method() === methods.delete &&
        new URL(response.url()).pathname === transactionPath,
    );
    await remove.click();
    expect((await deletedResponse).status()).toBe(successStatus);
    await expect(row).toHaveCount(0);
    expect(deleteRequests).toBe(2);
    expect(pageErrors).toEqual([]);
  });
}
