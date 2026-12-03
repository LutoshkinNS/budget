import type { QueryClient } from "@tanstack/react-query";

import { memberKeys } from "../member-keys.ts";

export function invalidateAccountMembers(
  queryClient: QueryClient,
  accountId: number,
) {
  return queryClient.invalidateQueries({
    queryKey: memberKeys.all(accountId),
  });
}
