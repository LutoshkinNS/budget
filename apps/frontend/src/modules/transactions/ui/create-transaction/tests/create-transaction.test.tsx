import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";

import { CreateTransaction } from "../create-transaction.tsx";

let runtime: ReturnType<typeof createApiRuntime>;
let queryClient: ReturnType<typeof createApiRuntime>["queryClient"];
const notifyError = vi.fn();

vi.mock(import("@/common/lib/notifications"), () => ({
  useNotifications: () => ({
    notifications: [],
    addNotification: vi.fn(),
    deleteNotification: vi.fn(),
  }),
}));

const ME = {
  accounts: [{ id: 42, name: "Счёт", initialBalance: 0, isOwner: true }],
  userId: 1,
};
const CATEGORIES = [
  { id: 3, accountId: 42, type: "expense", name: "Еда", iconKey: null },
];

const wrapper = ({ children }: PropsWithChildren) => (
  <ApiRuntimeContext.Provider value={runtime}>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  </ApiRuntimeContext.Provider>
);

// Сумма "0" не проходит валидацию POST, поэтому перед выбором категории
// вводится цифра на клавиатуре суммы.
function typeAmount() {
  fireEvent.click(screen.getByRole("button", { name: "5" }));
}

const pendingPosts: Array<() => void> = [];
let postShouldFail = false;

function stubHttp() {
  const posts: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (init?.method === "POST") {
        posts.push(url.pathname);
        const requestBody = JSON.parse(String(init.body));
        return new Promise<Response>((resolve) => {
          pendingPosts.push(() =>
            postShouldFail
              ? resolve(
                  Response.json(
                    { code: "SERVER_ERROR", statusCode: 500 },
                    { status: 500 },
                  ),
                )
              : resolve(
                  Response.json({
                    ...requestBody,
                    id: 7,
                    accountId: Number(url.pathname.split("/")[4]),
                    userId: 1,
                    date: "2026-10-01T00:00:00.000Z",
                  }),
                ),
          );
        });
      }
      if (url.pathname.endsWith("/categories")) {
        return Promise.resolve(Response.json(CATEGORIES));
      }
      return Promise.resolve(Response.json([]));
    }),
  );
  return posts;
}

beforeEach(() => {
  notifyError.mockReset();
  runtime = createApiRuntime({
    fetch: (input, init) => globalThis.fetch(input, init),
    notifyError,
  });
  queryClient = runtime.queryClient;
  queryClient.clear();
  window.localStorage.clear();
  postShouldFail = false;
});
afterEach(async () => {
  await act(async () => pendingPosts.splice(0).forEach((release) => release()));
  cleanup();
  runtime.dispose();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("CreateTransaction local save feedback", () => {
  it("sends one POST when the category is clicked twice before a rerender", async () => {
    const posts = stubHttp();
    queryClient.setQueryData(getAuthMeQueryKey(), ME);
    render(<CreateTransaction />, { wrapper });

    const card = await screen.findByRole("button", { name: "Еда" });
    typeAmount();
    // Оба события до перерисовки: guard блокирует второй submit.
    fireEvent.click(card);
    fireEvent.click(card);
    await waitFor(() => expect(posts).toHaveLength(1));
    await act(async () =>
      pendingPosts.splice(0).forEach((release) => release()),
    );
    expect(posts).toHaveLength(1);
  });

  it("freezes the form while the POST is in flight", async () => {
    stubHttp();
    queryClient.setQueryData(getAuthMeQueryKey(), ME);
    render(<CreateTransaction />, { wrapper });

    const card = await screen.findByRole("button", { name: "Еда" });
    typeAmount();
    fireEvent.click(card);
    await waitFor(() => expect(pendingPosts).toHaveLength(1));
    expect(card.matches(":disabled")).toBe(true);
    expect(
      screen.getByPlaceholderText("добавить комментарий").matches(":disabled"),
    ).toBe(true);

    await act(async () =>
      pendingPosts.splice(0).forEach((release) => release()),
    );
    await waitFor(() => expect(card.matches(":disabled")).toBe(false));
  });

  it("keeps the draft after a failed save and allows a retry", async () => {
    const posts = stubHttp();
    queryClient.setQueryData(getAuthMeQueryKey(), ME);
    render(<CreateTransaction />, { wrapper });

    const card = await screen.findByRole("button", { name: "Еда" });
    const comment = screen.getByPlaceholderText("добавить комментарий");
    if (!(comment instanceof HTMLInputElement))
      throw new Error("Expected comment input");
    fireEvent.change(comment, { target: { value: "кофе" } });
    typeAmount();

    // Первый POST падает: ввод сохраняется для повторной отправки.
    postShouldFail = true;
    fireEvent.click(card);
    await waitFor(() => expect(pendingPosts).toHaveLength(1));
    await act(async () =>
      pendingPosts.splice(0).forEach((release) => release()),
    );
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(comment.value).toBe("кофе");

    // Повторная отправка успешна: ввод очищается после ответа.
    postShouldFail = false;
    fireEvent.click(card);
    await waitFor(() => expect(posts).toHaveLength(2));
    await act(async () =>
      pendingPosts.splice(0).forEach((release) => release()),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(comment.value).toBe("");
  });
});
