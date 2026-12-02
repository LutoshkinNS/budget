import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { SubcategoryDTO } from "@/common/api/generate/model";
import { useCategorySubcategoriesList } from "@/common/api/generate/subcategories/subcategories.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useNotifications } from "@/common/lib/notifications";
import { useCurrentAccountId } from "@/modules/user";

import { subcategoryKeys } from "./subcategory-keys.ts";

export function useSubcategories(categoryId: number) {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  // Placeholder безопасен при отключённом запросе.
  const { data, isError } = useCategorySubcategoriesList(
    accountId ?? 1,
    categoryId,
    {
      query: {
        // exactOptionalPropertyTypes запрещает queryKey: undefined.
        ...(accountId !== undefined && {
          queryKey: subcategoryKeys.list(accountId, categoryId),
        }),
        enabled: accountId != null,
      },
      request: {
        transport,
        precondition: () => accountId != null,
      },
    },
  );
  const { addNotification } = useNotifications();
  useEffect(() => {
    if (!isError && data) {
      const validation = z.array(SubcategoryDTO).safeParse(data);
      if (!validation.success) {
        addNotification({
          id: "useSubcategoriesValidation",
          title: "Некорректные данные",
          message: "повторите запрос позднее",
        });
      }
    }
  }, [isError, data, addNotification]);

  const validation = z.array(SubcategoryDTO).safeParse(data);
  return { data: data && validation.success ? validation.data : [] };
}

export function useInvalidateSubcategories() {
  const queryClient = useQueryClient();
  return (accountId: number, categoryId: number) =>
    queryClient.invalidateQueries({
      queryKey: subcategoryKeys.list(accountId, categoryId),
    });
}
