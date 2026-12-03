import { useQueryClient } from "@tanstack/react-query";

import { API_ERROR_KIND, isApiError } from "@/common/api/api-error.ts";
import {
  accountsCreateInvitation,
  getAccountsListQueryKey,
  useAccountsCreateInvitation,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { invalidateAccountMembers } from "@/modules/account-members";
import { getSessionContext } from "@/modules/user";

export function useCreateInvitation() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  const { mutateAsync, ...mutation } = useAccountsCreateInvitation({
    mutation: {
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
          queryClient.invalidateQueries({
            queryKey: getAccountsListQueryKey(),
          }),
          invalidateAccountMembers(queryClient, variables.accountId),
        ]).catch(() => {
          console.warn("Invalid invitation response recovery failed");
        });
      },
      mutationFn: ({ accountId }) =>
        accountsCreateInvitation(accountId, {
          transport,
          responseRefinement: (response) =>
            typeof response === "object" &&
            response !== null &&
            "accountId" in response &&
            response.accountId === accountId,
        }),
    },
  });

  async function createInvitation(accountId: number) {
    return mutateAsync({ accountId });
  }

  return { createInvitation, ...mutation };
}
