import { useQueryClient } from "@tanstack/react-query";

import {
  getAccountsListQueryKey,
  useAccountsList,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";

export function useAccounts() {
  const { transport } = useApiRuntime();
  const { data, error, isError, ...other } = useAccountsList({
    request: { transport },
  });

  return { data: data ? data : [], error, isError, ...other };
}

export function useInvalidateAccounts() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: getAccountsListQueryKey(),
    });
}
