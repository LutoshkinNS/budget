import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_KIND, ApiError } from "@/common/api/api-error";
import { getAccountsListQueryKey } from "@/common/api/generate/accounts/accounts.gen";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context";
import { NotificationsProvider } from "@/common/lib/notifications";
import { useAccountMembers } from "@/modules/account-members";
import { useMe } from "@/modules/user";

import { useAccounts } from "../use-accounts";
import { useCreateInvitation } from "../use-create-invitation";
import { useUpdateAccount } from "../use-update-account";

const profile = {
  userId: 1,
  accounts: [
    { id: 42, name: "Исходное имя", initialBalance: 0, isOwner: true },
  ],
};
const fetchMock = vi.fn<typeof fetch>();
const notifyError = vi.fn();
let runtime: ReturnType<typeof createApiRuntime>;
function wrapper({ children }: PropsWithChildren) {
  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={runtime.queryClient}>
        <NotificationsProvider>{children}</NotificationsProvider>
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
  runtime.queryClient.clear();
  vi.unstubAllGlobals();
});

describe("account invalid-response reconciliation", () => {
  it.each(["update", "invitation"] as const)(
    "reconciles reads after %s without caching invalid data or repeating a write",
    async (operation) => {
      let accountReads = 0;
      let profileReads = 0;
      let memberReads = 0;
      fetchMock.mockImplementation(async (input, options) => {
        if (options?.method !== "GET")
          return Response.json({ invalid: true }, { status: 201 });
        if (String(input).endsWith("/auth/me")) {
          profileReads += 1;
          return Response.json(profile);
        }
        if (String(input).endsWith("/members")) {
          memberReads += 1;
          return Response.json([]);
        }
        accountReads += 1;
        return Response.json([]);
      });
      const { result } = renderHook(
        () => ({
          accounts: useAccounts(),
          members: useAccountMembers(),
          me: useMe(),
          update: useUpdateAccount(),
          invitation: useCreateInvitation(),
        }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.accounts.isSuccess).toBe(true));
      await waitFor(() =>
        expect(result.current.members.hasValidData).toBe(true),
      );
      let caught: unknown;
      await act(async () => {
        await (
          operation === "update"
            ? result.current.update.updateAccount(
                42,
                { name: "Не подтверждено", initialBalance: 10 },
                () => true,
              )
            : result.current.invitation.createInvitation(42)
        ).catch((error: unknown) => {
          caught = error;
        });
      });
      expect(caught).toBeInstanceOf(ApiError);
      expect(caught).toMatchObject({
        kind: API_ERROR_KIND.invalidResponse,
        statusCode: 201,
      });
      expect(
        runtime.queryClient
          .getMutationCache()
          .getAll()
          .find((mutation) => mutation.state.error)?.state.error,
      ).toBe(caught);
      expect(
        fetchMock.mock.calls.filter(([, options]) => options?.method !== "GET"),
      ).toHaveLength(1);
      await waitFor(() => expect(accountReads).toBe(2));
      expect(
        runtime.queryClient.getQueryData(getAccountsListQueryKey()),
      ).toEqual([]);
      expect(runtime.queryClient.getQueryData(getAuthMeQueryKey())).toEqual(
        profile,
      );
      if (operation === "update") expect(profileReads).toBe(1);
      if (operation === "invitation")
        await waitFor(() => expect(memberReads).toBe(2));
      expect(notifyError).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the original rejected account response when reconciliation callbacks fail", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ invalid: true }, { status: 201 }),
    );
    vi.spyOn(runtime.queryClient, "invalidateQueries").mockRejectedValue(
      new Error("Reconciliation unavailable"),
    );
    const { result } = renderHook(useUpdateAccount, { wrapper });
    let caught: unknown;
    await act(async () => {
      await result.current
        .updateAccount(42, { name: "Не подтверждено" }, () => true)
        .catch((error: unknown) => {
          caught = error;
        });
    });
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      kind: API_ERROR_KIND.invalidResponse,
      statusCode: 201,
    });
    expect(
      runtime.queryClient
        .getMutationCache()
        .getAll()
        .find((mutation) => mutation.state.error)?.state.error,
    ).toBe(caught);
    expect(runtime.queryClient.getQueryData(getAuthMeQueryKey())).toEqual(
      profile,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });
});
