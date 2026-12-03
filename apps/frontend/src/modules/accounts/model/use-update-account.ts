import { useQueryClient } from "@tanstack/react-query";

import {
  API_ERROR_KIND,
  isApiError,
} from "@/common/api/api-error.ts";
import {
  accountsUpdate,
  getAccountsListQueryKey,
  useAccountsUpdate,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import type { AccountUpdateDTO } from "@/common/api/generate/model";
import { UserInfoDTO } from "@/common/api/generate/model";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { invalidateTransactionSummary } from "@/modules/transactions";
import { getSessionContext } from "@/modules/user";

export function useUpdateAccount() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  function reconcileAuthMe() {
    void queryClient.invalidateQueries(
      { queryKey: getAuthMeQueryKey(), exact: true },
      { cancelRefetch: false },
    );
  }

  function invalidateAccountScope(accountId: number) {
    return Promise.all([
      queryClient.invalidateQueries({
        queryKey: getAccountsListQueryKey(),
      }),
      invalidateTransactionSummary(queryClient, accountId),
    ]);
  }

  const managedMutation = useAccountsUpdate({
    mutation: {
      mutationFn: ({ accountId, data }) =>
        accountsUpdate(accountId, data, {
          transport,
          responseRefinement: (response) =>
            isAccountResponseForId(response, accountId),
        }),
      onMutate: () => ({ token: session.captureRead() }),
      onError: (error, variables, context) => {
        if (
          !isApiError(error) ||
          error.kind !== API_ERROR_KIND.invalidResponse ||
          !context?.token ||
          !session.isCurrent(context.token)
        ) {
          return;
        }
        void Promise.all([
          invalidateAccountScope(variables.accountId),
          queryClient.invalidateQueries({
            queryKey: getAuthMeQueryKey(),
            exact: true,
          }),
        ]).catch(() => {
          console.warn("Invalid account response recovery failed");
        });
      },
      onSuccess: async (_data, variables, context) => {
        if (!context?.token || !session.isCurrent(context.token)) return;
        await invalidateAccountScope(variables.accountId);
      },
      meta: { localFeedback: true },
    },
  });
  const legacyMutation = useAccountsUpdate({
    mutation: {
      mutationFn: ({ accountId, data }) =>
        accountsUpdate(accountId, data, {
          transport,
          responseRefinement: (response) =>
            isAccountResponseForId(response, accountId),
        }),
      onMutate: () => ({ token: session.captureRead() }),
      onError: (error, variables, context) => {
        if (
          !isApiError(error) ||
          error.kind !== API_ERROR_KIND.invalidResponse ||
          !context?.token ||
          !session.isCurrent(context.token)
        ) {
          return;
        }
        void Promise.all([
          invalidateAccountScope(variables.accountId),
          queryClient.invalidateQueries({
            queryKey: getAuthMeQueryKey(),
            exact: true,
          }),
        ]).catch(() => {
          console.warn("Invalid account response recovery failed");
        });
      },
      onSuccess: async (_data, variables, context) => {
        if (!context?.token || !session.isCurrent(context.token)) return;
        await invalidateAccountScope(variables.accountId);
        await queryClient.invalidateQueries({
          queryKey: getAuthMeQueryKey(),
        });
      },
      meta: { localFeedback: true },
    },
  });

  const { mutate: rawMutate, ...rest } = legacyMutation;
  const mutate = (
    accountId: number,
    data: AccountUpdateDTO,
    options?: Parameters<typeof rawMutate>[1],
  ) => rawMutate({ accountId, data }, options);
  const { mutateAsync: managedMutateAsync } = managedMutation;

  const updateAccount = async (
    accountId: number,
    data: AccountUpdateDTO,
    isOriginCurrent: () => boolean,
  ) => {
    const session = getSessionContext(queryClient);
    const token = session.captureRead();
    const snapshot = session.getSnapshot();
    const cachedMe = UserInfoDTO.safeParse(
      queryClient.getQueryData(getAuthMeQueryKey()),
    );

    if (
      !token ||
      snapshot.actorId === null ||
      (snapshot.phase !== "authenticated" &&
        snapshot.phase !== "logout-pending") ||
      !cachedMe.success ||
      cachedMe.data.userId !== snapshot.actorId ||
      !cachedMe.data.accounts.some(
        (account) => account.id === accountId && account.isOwner,
      )
    ) {
      throw new Error("Не удалось обновить данные счёта");
    }

    const response = await managedMutateAsync({ accountId, data });

    if (!session.isCurrent(token)) {
      return response;
    }
    if (!isOriginCurrent()) {
      reconcileAuthMe();
      return response;
    }

    await queryClient.cancelQueries({
      queryKey: getAuthMeQueryKey(),
      exact: true,
    });

    if (!session.isCurrent(token)) {
      return response;
    }
    if (!isOriginCurrent()) {
      reconcileAuthMe();
      return response;
    }

    queryClient.setQueryData(getAuthMeQueryKey(), (current: unknown) => {
      const parsedMe = UserInfoDTO.safeParse(current);
      if (
        !parsedMe.success ||
        parsedMe.data.userId !== snapshot.actorId ||
        !parsedMe.data.accounts.some(
          (account) => account.id === accountId && account.isOwner,
        )
      ) {
        return current;
      }

      return {
        ...parsedMe.data,
        accounts: parsedMe.data.accounts.map((account) =>
          account.id === accountId
            ? {
                ...account,
                name: response.name,
                initialBalance: response.initialBalance,
              }
            : account,
        ),
      };
    });

    reconcileAuthMe();

    return response;
  };

  return { ...rest, mutate, updateAccount };
}

function isAccountResponseForId(response: unknown, accountId: number): boolean {
  return (
    typeof response === "object" &&
    response !== null &&
    "id" in response &&
    response.id === accountId
  );
}
