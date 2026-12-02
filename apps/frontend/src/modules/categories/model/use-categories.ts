import { z } from "zod";

import { useCategoriesList } from "@/common/api/generate/categories/categories.gen.ts";
import type { CategoriesListParams } from "@/common/api/generate/model";
import { CategoryDTO } from "@/common/api/generate/model";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { useCurrentAccountId } from "@/modules/user";

import { categoryKeys } from "./category-keys.ts";

export function useCategories(params?: CategoriesListParams) {
  const accountId = useCurrentAccountId();
  const { transport } = useApiRuntime();
  const query = useCategoriesList(accountId ?? 1, params, {
    query: {
      // exactOptionalPropertyTypes запрещает queryKey: undefined.
      ...(accountId !== undefined && {
        queryKey: categoryKeys.list(accountId, params),
      }),
      enabled: accountId != null,
    },
    request: {
      transport,
      precondition: () => accountId != null,
      responseRefinement: (response) =>
        isCategoriesResponseForAccount(response, accountId),
    },
  });
  const { data, isError } = query;

  const validation = z.array(CategoryDTO).safeParse(data);
  const hasValidData = data !== undefined && validation.success;
  const hasInvalidData = data !== undefined && !validation.success;

  return {
    ...query,
    data: hasValidData ? validation.data : [],
    hasAccount: accountId != null,
    hasValidData,
    // Disabled query остаётся isPending, поэтому isLoading ограничен счётом.
    isLoading: accountId != null && query.isLoading,
    isError: isError || hasInvalidData,
  };
}

function isCategoriesResponseForAccount(
  response: unknown,
  accountId: number | undefined,
): boolean {
  if (accountId === undefined || !Array.isArray(response)) return false;
  return response.every(
    (category: unknown) =>
      typeof category === "object" &&
      category !== null &&
      "accountId" in category &&
      category.accountId === accountId,
  );
}
