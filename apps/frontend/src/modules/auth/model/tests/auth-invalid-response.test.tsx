import type { PropsWithChildren } from "react";
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
} from "@/common/api/api-error";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { getSessionContext, useMe } from "@/modules/user";

import { useLogin } from "../use-login";
import { useLogout } from "../use-logout";

const profile = { userId: 1, accounts: [] };
const commands = {
  login: "login",
  devLogin: "devLogin",
  logout: "logout",
} as const;
const loginData = {
  id: 1,
  first_name: "Tester",
  auth_date: 1_782_844_000,
  hash: "a".repeat(64),
};
const fetchMock = vi.fn<typeof fetch>();
const notifyError = vi.fn();
const clients: ReturnType<typeof useQueryClient>[] = [];
let runtime: ReturnType<typeof createApiRuntime>;

function wrapper({ children }: PropsWithChildren) {
  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={runtime.queryClient}>
        {children}
      </QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  notifyError.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  runtime = createApiRuntime({
    fetch: (input, init) => globalThis.fetch(input, init),
    notifyError,
  });
  runtime.queryClient.setQueryData(getAuthMeQueryKey(), profile);
});
afterEach(() => {
  cleanup();
  runtime.dispose();
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

describe("auth response validation before successful mutation", () => {
  it("retains the invalid logout response when the later profile reconciliation fails", async () => {
    const { result } = renderHook(
      () => ({ client: useQueryClient(), logout: useLogout(), me: useMe() }),
      { wrapper },
    );
    const client = result.current.client;
    clients.push(client);
    client.setQueryData(getAuthMeQueryKey(), profile);
    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith("/auth/me")
        ? Response.json(
            { statusCode: 500, message: "private recovery failure" },
            { status: 500 },
          )
        : Response.json({ success: false }, { status: 201 }),
    );
    await act(async () => {
      const outcome = await result.current.logout.logout();
      expect(outcome).toMatchObject({
        status: "failed",
        error: { kind: API_ERROR_KIND.invalidResponse, statusCode: 201 },
      });
    });
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith("/auth/logout"),
      ),
    ).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith("/auth/me"),
      ),
    ).toHaveLength(1);
    expect(result.current.logout.errorMessage).toBe(
      API_ERROR_FEEDBACK.invalidMutationResponse.message,
    );
    expect(getSessionContext(client).getSnapshot().phase).toBe("authenticated");
    expect(notifyError).not.toHaveBeenCalled();
  });
  it.each(Object.values(commands))(
    "rejects success:false for %s before success and reconciles only after settling the session",
    async (command) => {
      const { result } = renderHook(
        () => ({
          client: useQueryClient(),
          login: useLogin(),
          logout: useLogout(),
          me: useMe(),
        }),
        { wrapper },
      );
      const client = result.current.client;
      clients.push(client);
      client.setQueryData(getAuthMeQueryKey(), profile);
      const session = getSessionContext(client);
      const phasesAtRead: string[] = [];
      fetchMock.mockImplementation(async (input) => {
        if (String(input).endsWith("/auth/me")) {
          phasesAtRead.push(session.getSnapshot().phase);
          return Response.json(profile);
        }
        return Response.json({ success: false }, { status: 202 });
      });
      await act(async () => {
        const outcome = await (command === commands.logout
          ? result.current.logout.logout()
          : command === commands.devLogin
            ? result.current.login.devLogin()
            : result.current.login.login(loginData));
        expect(outcome.status).toBe("failed");
        if (outcome.status !== "failed")
          throw new Error("Expected rejected auth response");
        expect(outcome.error).toBeInstanceOf(ApiError);
        expect(outcome.error).toMatchObject({
          kind: API_ERROR_KIND.invalidResponse,
          statusCode: 202,
        });
        if (command !== commands.devLogin) {
          expect(client.getMutationCache().getAll().at(-1)?.state.error).toBe(
            outcome.error,
          );
        }
      });
      expect(
        client
          .getMutationCache()
          .getAll()
          .some((mutation) => mutation.state.status === "success"),
      ).toBe(false);
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => !String(input).endsWith("/auth/me"),
        ),
      ).toHaveLength(1);
      expect(phasesAtRead).toHaveLength(1);
      expect(phasesAtRead).not.toContain("login-pending");
      expect(phasesAtRead).not.toContain("logout-pending");
      expect(client.getQueryData(getAuthMeQueryKey())).toEqual(profile);
      expect(notifyError).not.toHaveBeenCalled();
      const localMessage =
        command === commands.logout
          ? result.current.logout.errorMessage
          : result.current.login.errorMessage;
      expect(localMessage).toBe(
        API_ERROR_FEEDBACK.invalidMutationResponse.message,
      );
    },
  );
});
