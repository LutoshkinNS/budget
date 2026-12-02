import {
  accountsCreateInvitation,
  useAccountsCreateInvitation,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";

export function useCreateInvitation() {
  const { transport } = useApiRuntime();
  const { mutateAsync, ...mutation } = useAccountsCreateInvitation({
    mutation: {
      meta: { localFeedback: true },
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
