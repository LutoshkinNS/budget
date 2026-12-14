import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  flushAuthDiagnostics,
  initializeAuthDiagnosticJournal,
} from "@/common/api/diagnostics/auth-diagnostic-journal";
import { createAuthDiagnostics } from "@/common/api/diagnostics/auth-diagnostics-bootstrap";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import {
  AuthDiagnosticBatchDTO,
  type AuthDiagnosticEventDTOOutput,
  TransactionCreateDTO,
} from "@/common/api/generate/model";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { deferred } from "@/common/api/tests/deferred";

import { CreateTransaction } from "../create-transaction";

const PATH = {
  events: "/api/v1/auth/client-event",
  refresh: "/api/v1/auth/refresh",
  transactions: "/api/v1/accounts/42/transactions",
} as const;
const HEADER = { request: "X-Budget-Diagnostic-Request-Id" } as const;
const EVENT = {
  selected: "transaction_category_selected",
  started: "transaction_request_started",
  succeeded: "transaction_request_succeeded",
  refresh: "auth_refresh_started",
} as const;
const ME = {
  accounts: [{ id: 42, name: "Счёт", initialBalance: 0, isOwner: true }],
  userId: 1,
};
const CATEGORIES = [
  { id: 3, accountId: 42, type: "expense", name: "Еда", iconKey: null },
];
let runtime: ReturnType<typeof createApiRuntime> | undefined;
let removeListeners = () => {};
let releaseRefresh = () => {};

vi.mock(import("@/common/lib/notifications"), () => ({
  useNotifications: () => ({
    notifications: [],
    addNotification: vi.fn(),
    deleteNotification: vi.fn(),
  }),
}));

afterEach(async () => {
  await act(async () => releaseRefresh());
  cleanup();
  runtime?.dispose();
  runtime?.queryClient.clear();
  removeListeners();
  vi.clearAllTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

it("keeps two overlapping form actions and their retries separate from a selection rejected before HTTP", async () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("__BUDGET_RUNTIME_CONFIG__", { authDiagnosticsEnabled: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const listeners = vi.spyOn(window, "addEventListener");
  removeListeners = () => {
    for (const [type, listener] of listeners.mock.calls)
      window.removeEventListener(type, listener);
  };
  const events: AuthDiagnosticEventDTOOutput[] = [];
  const posts: Array<{ amount: number; requestId: string | null }> = [];
  const attempts = new Map<number, number>();
  const refreshEntered = deferred<void>();
  const refreshResponse = deferred<Response>();
  releaseRefresh = () =>
    refreshResponse.resolve(Response.json({ success: true }));
  let refreshes = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === PATH.events) {
      events.push(
        ...AuthDiagnosticBatchDTO.parse(JSON.parse(String(init?.body))).events,
      );
      return Response.json({ success: true });
    }
    if (path === PATH.refresh) {
      refreshes++;
      refreshEntered.resolve();
      return refreshResponse.promise;
    }
    if (path === PATH.transactions && init?.method === "POST") {
      const body = TransactionCreateDTO.parse(JSON.parse(String(init.body)));
      posts.push({
        amount: body.amount,
        requestId: new Headers(init.headers).get(HEADER.request),
      });
      const count = (attempts.get(body.amount) ?? 0) + 1;
      attempts.set(body.amount, count);
      return count === 1
        ? Response.json({}, { status: 401 })
        : Response.json({
            ...body,
            id: body.amount,
            accountId: 42,
            userId: 1,
            date: "2026-12-13T00:00:00.000Z",
          });
    }
    return Response.json(path.endsWith("/categories") ? CATEGORIES : []);
  });
  vi.stubGlobal("fetch", fetchImpl);
  initializeAuthDiagnosticJournal();
  const observer = createAuthDiagnostics();
  runtime = createApiRuntime({
    fetch: fetchImpl,
    notifyError: vi.fn(),
    ...(observer ? { observer } : {}),
  });
  const activeRuntime = runtime;
  activeRuntime.queryClient.setQueryData(getAuthMeQueryKey(), ME);
  const wrapper = ({ children }: PropsWithChildren) => (
    <ApiRuntimeContext.Provider value={activeRuntime}>
      <QueryClientProvider client={activeRuntime.queryClient}>
        {children}
      </QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
  render(
    <>
      <section aria-label="Первый расход">
        <CreateTransaction />
      </section>
      <section aria-label="Второй расход">
        <CreateTransaction />
      </section>
    </>,
    { wrapper },
  );
  const first = within(screen.getByRole("region", { name: "Первый расход" }));
  const second = within(screen.getByRole("region", { name: "Второй расход" }));
  const firstCategory = await first.findByRole("button", { name: "Еда" });
  const secondCategory = await second.findByRole("button", { name: "Еда" });
  await act(async () => fireEvent.click(firstCategory));
  await flushAuthDiagnostics();
  await waitFor(() =>
    expect(
      events.filter((event) => event.event === EVENT.selected),
    ).toHaveLength(1),
  );
  const invalidAction = events.find(
    (event) => event.event === EVENT.selected,
  )?.actionId;
  expect(invalidAction).toBeTypeOf("string");
  expect(posts).toHaveLength(0);

  fireEvent.click(first.getByRole("button", { name: "5" }));
  fireEvent.click(second.getByRole("button", { name: "6" }));
  act(() => {
    fireEvent.click(firstCategory);
    fireEvent.click(secondCategory);
  });
  await refreshEntered.promise;
  await waitFor(() => expect(posts).toHaveLength(2));
  await act(async () => releaseRefresh());
  await waitFor(() => expect(posts).toHaveLength(4));
  await waitFor(() => expect(firstCategory.matches(":disabled")).toBe(false));
  await waitFor(() => expect(secondCategory.matches(":disabled")).toBe(false));
  await flushAuthDiagnostics();
  await waitFor(() =>
    expect(
      events.filter((event) => event.event === EVENT.succeeded),
    ).toHaveLength(2),
  );
  const refreshId = events.find(
    (event) => event.event === EVENT.refresh,
  )?.refreshId;
  expect(refreshId).toBeTypeOf("string");
  expect(refreshes).toBe(1);
  const actionIds: string[] = [];
  for (const amount of [5, 6]) {
    const related = posts
      .filter((post) => post.amount === amount)
      .map((post) => {
        expect(post.requestId).toBeTypeOf("string");
        const start = events.find(
          (event) =>
            event.event === EVENT.started && event.requestId === post.requestId,
        );
        expect(start?.actionId).toBeTypeOf("string");
        if (!start?.actionId) throw new Error("Expected action correlation");
        return start;
      });
    expect(related).toHaveLength(2);
    expect(related[0]?.actionId).toBe(related[1]?.actionId);
    expect(related[1]?.refreshId).toBe(refreshId);
    expect(related[0]?.requestId).not.toBe(related[1]?.requestId);
    const actionId = related[0]?.actionId;
    if (!actionId) throw new Error("Expected expense action");
    expect(actionId).not.toBe(invalidAction);
    actionIds.push(actionId);
  }
  expect(new Set(actionIds).size).toBe(2);
  expect(
    events.filter(
      (event) =>
        event.event === EVENT.started && event.actionId === invalidAction,
    ),
  ).toEqual([]);
});
