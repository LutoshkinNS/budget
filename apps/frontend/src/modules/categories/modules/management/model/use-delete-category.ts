import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { useCategoriesDelete } from "@/common/api/generate/categories/categories.gen.ts";
import { CategoriesDeleteParams } from "@/common/api/generate/params/categories/categories.zod.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { errorHandler } from "@/common/lib/error-handler/error-handler.ts";
import { requireCurrentAccountId } from "@/modules/user";

import { invalidateCategories } from "../../../model/category-cache.ts";

import { deleteCategoryFormDataSchema } from "./schemas.ts";

export function useDeleteCategory() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const mutation = useCategoriesDelete({
    request: { transport },
    mutation: {
      meta: { localFeedback: true },
      onSuccess: (_data, variables) => {
        void invalidateCategories(queryClient, variables.accountId);
      },
    },
  });

  const deleteCategory = async (categoryId: string) => {
    const resultParsedFormData = deleteCategoryFormDataSchema.safeParse({
      categoryId,
    });

    if (!resultParsedFormData.success) {
      const fieldErrors = z.prettifyError(resultParsedFormData.error);
      errorHandler(fieldErrors);
      return;
    }

    const accountId = requireCurrentAccountId(queryClient);
    const resultDtoParsed = CategoriesDeleteParams.safeParse({
      accountId,
      categoryId: resultParsedFormData.data?.categoryId,
    });

    if (!resultDtoParsed.success) {
      const fieldErrors = z.prettifyError(resultDtoParsed.error);
      errorHandler(fieldErrors);
      return;
    }

    return await mutation.mutateAsync({
      accountId: resultDtoParsed.data.accountId,
      categoryId: resultDtoParsed.data.categoryId,
    });
  };

  return { deleteCategory, ...mutation };
}
