import { describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND } from "../api-error";
import { type ApiTransport, createApiTransport } from "../api-transport";
import * as accounts from "../generate/accounts/accounts.gen";
import * as auth from "../generate/authentication/authentication.gen";
import * as categories from "../generate/categories/categories.gen";
import { AuthClientEventNameDTO } from "../generate/model";
import * as subcategories from "../generate/subcategories/subcategories.gen";
import * as transactions from "../generate/transactions/transactions.gen";

const timestamp = "2026-10-15T09:00:00.000Z";
const category = {
  id: 3,
  accountId: 42,
  type: "expense",
  name: "Еда",
  iconKey: null,
} as const;
const subcategory = { id: 4, categoryId: 3, name: "Магазин" };
const account = {
  id: 42,
  ownerId: 1,
  name: "Счёт",
  initialBalance: 0,
  createdAt: timestamp,
};
const invitation = {
  id: 5,
  accountId: 42,
  code: "fixture-code",
  expiresAt: timestamp,
};
const transaction = {
  id: 7,
  accountId: 42,
  userId: 1,
  type: "expense",
  categoryId: 3,
  amount: 10,
  date: timestamp,
  description: null,
} as const;
const range = { from: timestamp, to: timestamp };
const success = { success: true };
type Endpoint = {
  name: string;
  expected: unknown;
  run(transport: ApiTransport): Promise<unknown>;
};
const endpoints: Endpoint[] = [
  {
    name: "AuthLogin",
    expected: success,
    run: (transport) =>
      auth.authLogin(
        { id: 1, first_name: "Tester", auth_date: 1, hash: "a".repeat(64) },
        { transport },
      ),
  },
  {
    name: "AuthLogout",
    expected: success,
    run: (transport) => auth.authLogout({ transport }),
  },
  {
    name: "AuthRefresh",
    expected: success,
    run: (transport) => auth.authRefresh({ transport }),
  },
  {
    name: "AuthMe",
    expected: { userId: 1, accounts: [] },
    run: (transport) => auth.authMe({ transport }),
  },
  {
    name: "AuthClientEvent",
    expected: success,
    run: (transport) =>
      auth.authClientEvent(
        {
          event: AuthClientEventNameDTO.enum.login_started,
          buildVersion: "test",
          displayMode: "browser",
          online: true,
        },
        { transport },
      ),
  },
  {
    name: "AccountsList",
    expected: [account],
    run: (transport) => accounts.accountsList({ transport }),
  },
  {
    name: "AccountsUpdate",
    expected: account,
    run: (transport) =>
      accounts.accountsUpdate(
        42,
        { name: "Счёт", initialBalance: 0 },
        { transport },
      ),
  },
  {
    name: "AccountsListMembers",
    expected: [{ userId: 1 }],
    run: (transport) => accounts.accountsListMembers(42, { transport }),
  },
  {
    name: "AccountsCreateInvitation",
    expected: invitation,
    run: (transport) => accounts.accountsCreateInvitation(42, { transport }),
  },
  {
    name: "AccountsRedeemInvitation",
    expected: invitation,
    run: (transport) =>
      accounts.accountsRedeemInvitation(
        { code: invitation.code },
        { transport },
      ),
  },
  {
    name: "CategoriesList",
    expected: [category],
    run: (transport) => categories.categoriesList(42, undefined, { transport }),
  },
  {
    name: "CategoriesGet",
    expected: category,
    run: (transport) => categories.categoriesGet(42, 3, { transport }),
  },
  {
    name: "CategoriesCreate",
    expected: category,
    run: (transport) =>
      categories.categoriesCreate(
        42,
        { name: category.name, type: category.type },
        { transport },
      ),
  },
  {
    name: "CategoriesUpdate",
    expected: category,
    run: (transport) =>
      categories.categoriesUpdate(
        42,
        3,
        { name: category.name },
        { transport },
      ),
  },
  {
    name: "CategorySubcategoriesList",
    expected: [subcategory],
    run: (transport) =>
      subcategories.categorySubcategoriesList(42, 3, { transport }),
  },
  {
    name: "CategorySubcategoriesGet",
    expected: subcategory,
    run: (transport) =>
      subcategories.categorySubcategoriesGet(42, 3, 4, { transport }),
  },
  {
    name: "CategorySubcategoriesCreate",
    expected: subcategory,
    run: (transport) =>
      subcategories.categorySubcategoriesCreate(
        42,
        3,
        { name: subcategory.name },
        { transport },
      ),
  },
  {
    name: "TransactionsList",
    expected: [transaction],
    run: (transport) => transactions.transactionsList(42, range, { transport }),
  },
  {
    name: "TransactionsGet",
    expected: transaction,
    run: (transport) => transactions.transactionsGet(42, 7, { transport }),
  },
  {
    name: "TransactionsSummary",
    expected: {
      initialBalance: 0,
      incomeTotal: 0,
      expenseTotal: 10,
      periodBalance: -10,
      totalBalance: -10,
    },
    run: (transport) =>
      transactions.transactionsSummary(42, range, { transport }),
  },
  {
    name: "TransactionsCategorySummary",
    expected: {
      totalAmount: 0,
      previousTotalAmount: 0,
      changePercent: null,
      transactionCount: 0,
      categories: [],
    },
    run: (transport) =>
      transactions.transactionsCategorySummary(
        42,
        { ...range, compareFrom: timestamp, compareTo: timestamp },
        { transport },
      ),
  },
  {
    name: "TransactionsCreate",
    expected: transaction,
    run: (transport) =>
      transactions.transactionsCreate(
        42,
        { amount: 10, categoryId: 3, type: transaction.type },
        { transport },
      ),
  },
  {
    name: "TransactionsUpdate",
    expected: transaction,
    run: (transport) =>
      transactions.transactionsUpdate(
        42,
        7,
        {
          amount: 10,
          categoryId: 3,
          type: transaction.type,
          date: timestamp,
          description: null,
        },
        { transport },
      ),
  },
];
const voidEndpoints = [
  {
    name: "CategoriesDelete",
    run: (transport: ApiTransport) =>
      categories.categoriesDelete(42, 3, { transport }),
  },
  {
    name: "CategorySubcategoriesDelete",
    run: (transport: ApiTransport) =>
      subcategories.categorySubcategoriesDelete(42, 3, 4, { transport }),
  },
  {
    name: "TransactionsDelete",
    run: (transport: ApiTransport) =>
      transactions.transactionsDelete(42, 7, { transport }),
  },
];

describe("all exported generated application endpoints validate responses", () => {
  it.each(endpoints)(
    "$name admits its valid response",
    async ({ expected, run }) => {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        Response.json(expected),
      );
      await expect(run(createApiTransport(fetchMock))).resolves.toEqual(
        expected,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(endpoints)(
    "$name rejects malformed 202 before admitting data",
    async ({ run }) => {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        Response.json({ invalid: true }, { status: 202 }),
      );
      await expect(run(createApiTransport(fetchMock))).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: 202,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(voidEndpoints)(
    "$name accepts explicit 204 without reading a body",
    async ({ run }) => {
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response(null, { status: 204 }),
      );
      await expect(run(createApiTransport(fetchMock))).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(voidEndpoints)(
    "$name rejects unexpected JSON200",
    async ({ run }) => {
      const fetchMock = vi.fn<typeof fetch>(async () => Response.json(success));
      await expect(run(createApiTransport(fetchMock))).rejects.toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: 200,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});
