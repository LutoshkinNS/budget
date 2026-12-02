import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { ApiError } from "@/common/api/api-error.ts";
import {
  categoriesCreate,
  useCategoriesCreate,
} from "@/common/api/generate/categories/categories.gen.ts";
import { CategoryCreateDTO } from "@/common/api/generate/model";
import { BusinessErrorCodeDTO } from "@/common/api/generate/model/businessErrorCodeDTO.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { errorHandler } from "@/common/lib/error-handler/error-handler.ts";
import { requireCurrentAccountId } from "@/modules/user";

import { invalidateCategories } from "../../../model/category-cache.ts";

import { matchesCategoryScope } from "./matches-category-scope.ts";

export type CategoryCreateData = Omit<CategoryCreateDTO, "type"> & {
  type?: CategoryCreateDTO["type"] | undefined;
};

export function getCreateCategoryErrorMessage(error: unknown) {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === BusinessErrorCodeDTO.enum.CATEGORY_ALREADY_EXISTS) {
    return "Категория с таким названием уже существует";
  }
  return error.message;
}

export function useCreateCategory() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const mutation = useCategoriesCreate({
    mutation: {
      mutationFn: ({ accountId, data }) =>
        categoriesCreate(accountId, data, {
          transport,
          responseRefinement: (response) =>
            matchesCategoryScope(response, accountId),
        }),
      meta: { localFeedback: true },
      onSuccess: (_data, variables) => {
        void invalidateCategories(queryClient, variables.accountId);
      },
    },
  });

  const createCategory = async (data: CategoryCreateData) => {
    const validateResult = CategoryCreateDTO.safeParse({
      ...data,
      type: data.type ?? "expense",
    });

    if (!validateResult.success) {
      const fieldErrors = z.prettifyError(validateResult.error);
      errorHandler(fieldErrors);
      return;
    }

    return mutation.mutateAsync({
      accountId: requireCurrentAccountId(queryClient),
      data: {
        ...validateResult.data,
        iconKey: validateResult.data.iconKey ?? null,
      },
    });
  };

  return {
    createCategory,
    errorMessage: getCreateCategoryErrorMessage(mutation.error),
    ...mutation,
  };
}
