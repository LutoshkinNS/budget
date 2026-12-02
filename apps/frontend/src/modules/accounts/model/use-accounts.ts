import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  getAccountsListQueryKey,
  useAccountsList,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { AccountDTO } from "@/common/api/generate/model";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useNotifications } from "@/common/lib/notifications";

export function useAccounts() {
  const { transport } = useApiRuntime();
  const { data, error, isError, ...other } = useAccountsList({
    request: { transport },
  });
  const { addNotification } = useNotifications();

  useEffect(() => {
    if (!isError && data) {
      const validation = z.array(AccountDTO).safeParse(data);
      if (!validation.success) {
        addNotification({
          id: "useCategoriesValidation",
          title: "Некорректные данные",
          message: "повторите запрос позднее",
        });
      }
    }
  }, [isError, data, addNotification]);

  return { data: data ? data : [], error, isError, ...other };
}

export function useInvalidateAccounts() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: getAccountsListQueryKey(),
    });
}
