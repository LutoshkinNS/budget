import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { EditTransactionForm } from "@/modules/transactions";

import { mountQueryTestRoot } from "./mount-query-test-root";

const clients: ReturnType<typeof mountQueryTestRoot>["client"][] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

it("keeps invalid mutation uncertainty global without a second inline retry error", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (_input, options) =>
    options?.method === "PATCH"
      ? Response.json({ invalid: true }, { status: 202 })
      : Response.json([
          { id: 3, accountId: 1, type: "expense", name: "Еда", iconKey: null },
        ]),
  );
  vi.stubGlobal("fetch", fetchMock);
  const root = mountQueryTestRoot();
  clients.push(root.client);
  root.client.setQueryData(getAuthMeQueryKey(), {
    userId: 2,
    accounts: [{ id: 1, name: "Счёт", initialBalance: 0, isOwner: true }],
  });
  const onSaved = vi.fn();
  root.rerenderChildren(
    <EditTransactionForm
      transaction={{
        id: 7,
        accountId: 1,
        userId: 2,
        type: "expense",
        amount: 25,
        categoryId: 3,
        date: "2026-10-15T09:00:00.000Z",
        description: null,
      }}
      actorId={2}
      onSaved={onSaved}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Категория" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText(
    "Сервер вернул некорректный ответ. Изменения могли сохраниться — проверьте актуальные данные перед повтором.",
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Сохранить" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(
    screen.queryByText(
      "Не удалось сохранить операцию. Проверьте данные и повторите попытку.",
    ),
  ).toBeNull();
  expect(screen.getAllByRole("button", { name: "×" })).toHaveLength(1);
  expect(onSaved).not.toHaveBeenCalled();
  expect(
    fetchMock.mock.calls.filter(([, options]) => options?.method === "PATCH"),
  ).toHaveLength(1);
});
