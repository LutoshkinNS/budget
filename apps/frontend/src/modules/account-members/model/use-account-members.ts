import { z } from "zod";

import { useAccountsListMembers } from "@/common/api/generate/accounts/accounts.gen.ts";
import { AccountMemberDTO } from "@/common/api/generate/model";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useCurrentAccountId } from "@/modules/user";

import { memberKeys } from "./member-keys.ts";

export function useAccountMembers() {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  // Placeholder безопасен при отключённом запросе.
  const query = useAccountsListMembers(accountId ?? 1, {
    query: {
      // exactOptionalPropertyTypes запрещает queryKey: undefined.
      ...(accountId !== undefined && { queryKey: memberKeys.all(accountId) }),
      enabled: accountId != null,
      select: (data) =>
        data.map((member) => ({
          userId: member.userId,
          ...(member.firstName !== undefined
            ? { firstName: member.firstName }
            : {}),
          ...(member.photoUrl !== undefined
            ? { photoUrl: member.photoUrl }
            : {}),
        })),
    },
    request: {
      transport,
      precondition: () => accountId != null,
    },
  });
  const { data, isError } = query;

  const validation = z.array(AccountMemberDTO).safeParse(data);
  const hasValidData = data !== undefined && validation.success;
  const hasInvalidData = data !== undefined && !validation.success;

  return {
    data: hasValidData ? validation.data : [],
    hasAccount: accountId != null,
    hasValidData,
    isFetching: query.isFetching,
    isLoading: accountId != null && query.isLoading,
    isError: isError || hasInvalidData,
    refetch: query.refetch,
  };
}
