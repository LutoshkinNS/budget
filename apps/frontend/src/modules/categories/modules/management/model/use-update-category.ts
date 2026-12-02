import { useQueryClient } from "@tanstack/react-query";

import {
  categoriesUpdate,
  useCategoriesUpdate,
} from "@/common/api/generate/categories/categories.gen.ts";
import type { CategoryUpdateDTO } from "@/common/api/generate/model";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { requireCurrentAccountId } from "@/modules/user";

import { invalidateCategories } from "../../../model/category-cache.ts";

import { matchesCategoryScope } from "./matches-category-scope.ts";

export type CategoryUpdatedScope = {
  accountId: number;
  categoryId: number;
};

export type CategoryUpdatedCallback = (
  scope: CategoryUpdatedScope,
) => Promise<void> | void;

export function useUpdateCategory(options?: {
  onCategoryUpdated?: CategoryUpdatedCallback;
}) {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const { mutateAsync: rawMutateAsync, ...rest } = useCategoriesUpdate({
    mutation: {
      mutationFn: ({ accountId, categoryId, data }) =>
        categoriesUpdate(accountId, categoryId, data, {
          transport,
          responseRefinement: (response) =>
            matchesCategoryScope(response, accountId, categoryId),
        }),
      meta: { localFeedback: true },
      onSuccess: async (_category, variables) => {
        void invalidateCategories(
          queryClient,
          variables.accountId,
          variables.categoryId,
        );
        await options?.onCategoryUpdated?.({
          accountId: variables.accountId,
          categoryId: variables.categoryId,
        });
      },
    },
  });

  const mutateAsync = (
    variables: { categoryId: number; data: CategoryUpdateDTO },
    options?: Parameters<typeof rawMutateAsync>[1],
  ) =>
    rawMutateAsync(
      { accountId: requireCurrentAccountId(queryClient), ...variables },
      options,
    );

  return { mutateAsync, ...rest };
}
