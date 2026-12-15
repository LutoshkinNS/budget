import { memo, useEffect, useState } from "react";
import { QueryClient } from "@tanstack/react-query";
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
import { ApiRuntimeQueryClientProvider as QueryClientProvider } from "@/common/api/tests/api-runtime-test-provider";
import { deferred } from "@/common/api/tests/deferred";
import { getSessionContext } from "@/modules/user";

import { PrivateLayout } from "../private";

const { navigate, mountPrivate } = vi.hoisted(() => ({
  navigate: vi.fn(),
  mountPrivate: vi.fn(),
}));

function PrivateScreen() {
  const [draft, setDraft] = useState("");
  useEffect(() => {
    mountPrivate();
  }, []);
  return (
    <input
      aria-label="Черновик"
      value={draft}
      onChange={(event) => {
        setDraft(event.currentTarget.value);
      }}
    />
  );
}

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  Outlet: memo(PrivateScreen),
  useNavigate: () => navigate,
}));

vi.mock(import("@/modules/navigation"), () => ({
  Navigation: () => (
    <nav>
      <button type="button">Разделы</button>
    </nav>
  ),
}));

const key = getAuthMeQueryKey();
const APP_PENDING_SELECTOR = "[data-app-pending]";
const me = { userId: 1, accounts: [] };
const fetchMock = vi.fn<typeof fetch>();
let client: QueryClient;
const getSessionToken = () => getSessionContext(client).getSnapshot().token;

function renderPrivate() {
  return render(
    <QueryClientProvider client={client} getSessionToken={getSessionToken}>
      <PrivateLayout />
    </QueryClientProvider>,
  );
}

function errorResponse(statusCode: number) {
  return Response.json(
    { statusCode, code: "test", message: "Ошибка" },
    {
      status: statusCode,
    },
  );
}

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("private auth boundary", () => {
  it.each([
    "server error",
    "network error",
    "invalid response",
    "invalid cache",
  ] as const)(
    "keeps navigation usable and blocks private mount before retry after %s",
    async (failure) => {
      const read = deferred<Response>();
      if (failure === "invalid cache") {
        client.setQueryData(key, { userId: 1, accounts: false });
        fetchMock.mockResolvedValueOnce(Response.json(me));
      } else {
        fetchMock
          .mockReturnValueOnce(read.promise)
          .mockResolvedValueOnce(Response.json(me));
      }
      renderPrivate();

      try {
        expect(screen.getByRole("button", { name: "Разделы" })).toBeInstanceOf(
          HTMLButtonElement,
        );
        expect(mountPrivate).not.toHaveBeenCalled();
        if (failure !== "invalid cache") {
          const pendingMarker = document.querySelector(APP_PENDING_SELECTOR);
          expect(pendingMarker).not.toBeNull();
          expect(pendingMarker).toHaveProperty("hidden", true);
          expect(pendingMarker?.getAttribute("aria-hidden")).toBe("true");
          expect(
            screen.queryByRole("textbox", { name: "Черновик" }),
          ).toBeNull();
          if (failure === "server error") read.resolve(errorResponse(500));
          if (failure === "network error")
            read.reject(new TypeError("Disconnected"));
          if (failure === "invalid response")
            read.resolve(Response.json({ accounts: [] }));
        }
        const retry = await screen.findByRole("button", { name: /повторить/i });
        expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
        expect(screen.queryByRole("textbox", { name: "Черновик" })).toBeNull();
        expect(mountPrivate).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();

        fireEvent.click(retry);

        expect(
          await screen.findByRole("textbox", { name: "Черновик" }),
        ).not.toBeNull();
        expect(mountPrivate).toHaveBeenCalledTimes(1);
        expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
      } finally {
        read.resolve(Response.json(me));
      }
    },
  );

  it("closes a cached private screen on a final 401 and redirects to login", async () => {
    client.setQueryData(key, me);
    fetchMock
      .mockResolvedValueOnce(errorResponse(401))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(errorResponse(401));
    renderPrivate();
    expect(screen.getByRole("textbox", { name: "Черновик" })).not.toBeNull();

    await act(async () => {
      await client.invalidateQueries({ queryKey: key });
    });

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({ to: "/login", replace: true }),
    );
    expect(navigate).toHaveBeenCalledOnce();
    expect(screen.queryByRole("textbox", { name: "Черновик" })).toBeNull();
    expect(document.querySelector(APP_PENDING_SELECTOR)).not.toBeNull();
  });

  it("keeps usable private data unmarked during a failed background auth refresh", async () => {
    client.setQueryData(key, me);
    const read = deferred<Response>();
    fetchMock.mockReturnValueOnce(read.promise);
    renderPrivate();
    const draft = screen.getByRole("textbox", { name: "Черновик" });
    fireEvent.change(draft, { target: { value: "Сохранённый ввод" } });

    try {
      act(() => {
        void client.invalidateQueries({ queryKey: key });
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

      expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
      expect(screen.getByRole("textbox", { name: "Черновик" })).toBe(draft);
      expect(draft).toHaveProperty("value", "Сохранённый ввод");

      await act(async () => read.resolve(errorResponse(500)));
      await screen.findByText(/Не удалось обновить данные авторизации/);

      expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
      expect(screen.getByRole("textbox", { name: "Черновик" })).toBe(draft);
      expect(draft).toHaveProperty("value", "Сохранённый ввод");
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      read.resolve(Response.json(me));
    }
  });

  it("keeps a slow initial check alive and admits its late success", async () => {
    vi.useFakeTimers();
    const read = deferred<Response>();
    fetchMock.mockReturnValueOnce(read.promise);
    renderPrivate();
    const session = getSessionContext(client);
    const snapshot = session.getSnapshot();
    try {
      expect(fetchMock).toHaveBeenCalledOnce();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_001);
      });

      expect(navigate).not.toHaveBeenCalled();
      expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
      expect(screen.getByRole("button", { name: /повторить/i })).toHaveProperty(
        "disabled",
        false,
      );
      expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      expect(session.getSnapshot()).toBe(snapshot);
      expect(mountPrivate).not.toHaveBeenCalled();
      await act(async () => {
        read.resolve(Response.json(me));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole("textbox", { name: "Черновик" })).not.toBeNull();
      expect(mountPrivate).toHaveBeenCalledOnce();
      expect(client.getQueryData(key)).toEqual(me);
    } finally {
      read.resolve(Response.json(me));
    }
  });

  it("restarts each slow check once and rejects cancelled attempts' late responses", async () => {
    vi.useFakeTimers();
    const oldRead = deferred<Response>();
    const newRead = deferred<Response>();
    const lastRead = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise)
      .mockReturnValueOnce(lastRead.promise);
    renderPrivate();
    try {
      await act(async () => vi.advanceTimersByTimeAsync(12_001));
      const oldSignal = fetchMock.mock.calls[0]?.[1]?.signal;
      const retry = screen.getByRole("button", { name: /повторить/i });
      await act(async () => {
        fireEvent.click(retry);
        fireEvent.click(retry);
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(oldSignal?.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
      expect(mountPrivate).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_001);
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /повторить/i }));
        fireEvent.click(screen.getByRole("button", { name: /повторить/i }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      expect(fetchMock.mock.calls[2]?.[1]?.signal?.aborted).toBe(false);
      await act(async () => {
        lastRead.resolve(Response.json(me));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole("textbox", { name: "Черновик" })).not.toBeNull();
      await act(async () => {
        oldRead.resolve(errorResponse(401));
        newRead.resolve(Response.json({ userId: 2, accounts: [] }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(client.getQueryData(key)).toEqual(me);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      oldRead.resolve(Response.json(me));
      newRead.resolve(Response.json(me));
      lastRead.resolve(Response.json(me));
    }
  });

  it("remounts the private draft after a batched A → B → A lifetime change", async () => {
    client.setQueryData(key, me);
    renderPrivate();
    fireEvent.change(screen.getByRole("textbox", { name: "Черновик" }), {
      target: { value: "Предыдущая сессия" },
    });
    const session = getSessionContext(client);
    act(() => {
      const next = session.apply(session.getSnapshot().token, {
        type: "me-valid",
        actorId: 2,
      });
      if (next === null) throw new Error("Expected an accepted new actor");
      session.apply(next, { type: "me-valid", actorId: 1 });
    });

    await waitFor(() => expect(mountPrivate).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "Черновик" })).toHaveProperty(
      "value",
      "",
    );
  });

  it("keeps an initial refresh deadline recoverable without changing session authority", async () => {
    vi.useFakeTimers();
    const refresh = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(errorResponse(401))
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(Response.json(me));
    renderPrivate();
    const session = getSessionContext(client);
    const snapshot = session.getSnapshot();
    try {
      await act(async () => vi.advanceTimersByTimeAsync(30_001));
      expect(
        screen.getByRole("heading", { name: "Не удалось проверить вход" }),
      ).not.toBeNull();
      expect(screen.getByRole("alert")).not.toBeNull();
      expect(document.querySelector(APP_PENDING_SELECTOR)).toBeNull();
      expect(session.getSnapshot()).toBe(snapshot);
      expect(navigate).not.toHaveBeenCalled();
      expect(mountPrivate).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /повторить/i }));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole("textbox", { name: "Черновик" })).not.toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      refresh.resolve(Response.json({ success: true }));
    }
  });
});
