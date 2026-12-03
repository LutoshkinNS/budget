import type { PropsWithChildren } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAppQueryClient } from "@/common/api/app-query";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { BusinessErrorCodeDTO } from "@/common/api/generate/model";
import { ApiRuntimeQueryClientProvider } from "@/common/api/tests/api-runtime-test-provider";
import { deferred } from "@/common/api/tests/deferred";
import { getSessionContext, switchAccount } from "@/modules/user";

import { CategoryEditor } from "../category-editor";

const category = {
  id: 3,
  accountId: 1,
  type: "expense",
  name: "Покупки",
  iconKey: "groceries",
} as const;
const onCategoryUpdated =
  vi.fn<(scope: { accountId: number; categoryId: number }) => Promise<void>>();
const notifyError = vi.fn();
const fetchMock = vi.fn<typeof fetch>();
let client: ReturnType<typeof createAppQueryClient>;
function wrapper({ children }: PropsWithChildren) {
  return (
    <ApiRuntimeQueryClientProvider client={client}>
      {children}
    </ApiRuntimeQueryClientProvider>
  );
}
function view(onClose = vi.fn()) {
  return render(
    <CategoryEditor
      category={category}
      onClose={onClose}
      onCategoryUpdated={onCategoryUpdated}
    />,
    { wrapper },
  );
}
beforeEach(() => {
  client = createAppQueryClient(notifyError);
  client.setQueryData(getAuthMeQueryKey(), {
    userId: 1,
    accounts: [{ id: 1, name: "Счёт", initialBalance: 0, isOwner: true }],
  });
  switchAccount(client, 1);
  fetchMock.mockReset();
  notifyError.mockReset();
  onCategoryUpdated.mockReset();
  onCategoryUpdated.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

describe("CategoryEditor", () => {
  it.each(["unmount", "session"] as const)(
    "does not close a stale editor after valid success following %s",
    async (transition) => {
      const response = deferred<Response>();
      fetchMock.mockReturnValue(response.promise);
      const onClose = vi.fn();
      const old = view(onClose);
      fireEvent.change(screen.getByLabelText("Наименование категории"), {
        target: { value: "Старое сохранение" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      if (transition === "unmount") {
        old.unmount();
        view();
        fireEvent.change(screen.getByLabelText("Наименование категории"), {
          target: { value: "Новый черновик" },
        });
      } else {
        getSessionContext(client).beginCommand("login");
      }
      response.resolve(
        Response.json({ ...category, name: "Старое сохранение" }),
      );
      await waitFor(() =>
        expect(
          client
            .getMutationCache()
            .getAll()
            .some((mutation) => mutation.state.status === "success"),
        ).toBe(true),
      );
      expect(onClose).not.toHaveBeenCalled();
      if (transition === "unmount")
        expect(screen.getByLabelText("Наименование категории")).toHaveProperty(
          "value",
          "Новый черновик",
        );
    },
  );
  it("trims a renamed category and preserves its ID and selected icon", async () => {
    const onClose = vi.fn();
    fetchMock.mockResolvedValue(
      Response.json({ ...category, name: "Новое имя" }),
    );
    view(onClose);
    fireEvent.change(screen.getByLabelText("Наименование категории"), {
      target: { value: "  Новое имя  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/accounts/1/categories/3",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ name: "Новое имя", iconKey: category.iconKey }),
      }),
    );
    expect(onCategoryUpdated).toHaveBeenCalledExactlyOnceWith({
      accountId: 1,
      categoryId: 3,
    });
  });

  it("rejects whitespace locally and retains the draft after a duplicate response", async () => {
    const onClose = vi.fn();
    view(onClose);
    const name = screen.getByLabelText("Наименование категории");
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Наименование категории обязательно")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(
      Response.json(
        {
          statusCode: 409,
          code: BusinessErrorCodeDTO.enum.CATEGORY_ALREADY_EXISTS,
          message: "Категория уже существует.",
        },
        { status: 409 },
      ),
    );
    fireEvent.change(name, { target: { value: "Занято" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Категория с таким названием уже существует");
    expect(name).toHaveProperty("value", "Занято");
    expect(onClose).not.toHaveBeenCalled();
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("discards draft changes when cancelled", () => {
    const onClose = vi.fn();
    view(onClose);
    expect(
      screen
        .getByRole("button", { name: "Продукты" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Такси" }));
    fireEvent.change(screen.getByLabelText("Наименование категории"), {
      target: { value: "Черновик" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retains a failed empty selection and permits retry after one global error", async () => {
    const onClose = vi.fn();
    fetchMock
      .mockRejectedValueOnce(new TypeError("Network failure"))
      .mockResolvedValueOnce(Response.json({ ...category, iconKey: null }));
    view(onClose);
    fireEvent.click(screen.getByRole("button", { name: "Без иконки" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Сохранить" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "Без иконки" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/accounts/1/categories/3",
      expect.objectContaining({
        body: JSON.stringify({ name: category.name, iconKey: null }),
      }),
    );
  });

  it("blocks saving and cancellation while pending", async () => {
    const response = deferred<Response>();
    fetchMock.mockReturnValue(response.promise);
    const onClose = vi.fn();
    view(onClose);
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "Сохранить" })
        .hasAttribute("disabled"),
    ).toBe(true);
    response.resolve(Response.json(category));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});
