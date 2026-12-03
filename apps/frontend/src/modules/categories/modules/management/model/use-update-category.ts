import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { API_ERROR_KIND, isApiError } from "@/common/api/api-error.ts";
import {
  categoriesUpdate,
  getCategoriesUpdateMutationKey,
} from "@/common/api/generate/categories/categories.gen.ts";
import { CategoryUpdateDTO } from "@/common/api/generate/model";
import { BusinessErrorCodeDTO } from "@/common/api/generate/model/businessErrorCodeDTO.ts";
import { createMutationErrorHandler } from "@/common/api/mutation-feedback.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import {
  getCurrentAccountIdSnapshot,
  getCurrentUserIdSnapshot,
  getSessionContext,
  requireCurrentAccountId,
} from "@/modules/user";

import { invalidateCategories } from "../../../model/category-cache.ts";

import { matchesCategoryScope } from "./matches-category-scope.ts";

export type CategoryUpdatedScope = {
  accountId: number;
  categoryId: number;
};

export type CategoryUpdatedCallback = (
  scope: CategoryUpdatedScope,
) => Promise<void> | void;

const categoryUpdateVariablesSchema = z.object({
  invocationId: z.number().int(),
  accountId: z.number().int(),
  categoryId: z.number().int(),
  data: CategoryUpdateDTO,
  sessionRevision: z.number().int(),
  actorId: z.number().int().nullable(),
});
type CategoryUpdateVariables = z.infer<typeof categoryUpdateVariablesSchema>;

export function useUpdateCategory(options?: {
  onCategoryUpdated?: CategoryUpdatedCallback;
}) {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  const invocationId = useRef(0);
  const isMounted = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string>();

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const mutation = useMutation({
    mutationKey: getCategoriesUpdateMutationKey(),
    mutationFn: ({ accountId, categoryId, data }: CategoryUpdateVariables) =>
      categoriesUpdate(accountId, categoryId, data, {
        transport,
        responseRefinement: (response) =>
          matchesCategoryScope(response, accountId, categoryId),
      }),
    meta: {
      handleError: createMutationErrorHandler(
        categoryUpdateVariablesSchema,
        (error, variables) => {
          if (
            !isMounted.current ||
            invocationId.current !== variables.invocationId ||
            session.getSnapshot().token.revision !== variables.sessionRevision ||
            session.getSnapshot().actorId !== variables.actorId ||
            getCurrentUserIdSnapshot(queryClient) !== variables.actorId ||
            getCurrentAccountIdSnapshot(queryClient) !== variables.accountId ||
            error.kind !== API_ERROR_KIND.http ||
            error.code !== BusinessErrorCodeDTO.enum.CATEGORY_ALREADY_EXISTS
          ) {
            return false;
          }
          setErrorMessage("Категория с таким названием уже существует");
          return true;
        },
      ),
    },
    onError: async (error, variables) => {
      if (
        !isInvalidResponseError(error) ||
        session.getSnapshot().token.revision !== variables.sessionRevision
      ) {
        return;
      }
      try {
        await invalidateCategories(
          queryClient,
          variables.accountId,
          variables.categoryId,
        );
        await options?.onCategoryUpdated?.({
          accountId: variables.accountId,
          categoryId: variables.categoryId,
        });
      } catch {
        console.warn("Invalid category response recovery failed");
      }
    },
    onSuccess: async (_category, variables) => {
      if (
        session.getSnapshot().token.revision !== variables.sessionRevision ||
        session.getSnapshot().actorId !== variables.actorId ||
        getCurrentUserIdSnapshot(queryClient) !== variables.actorId
      ) {
        return;
      }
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
  });

  const mutateAsync = (
    variables: { categoryId: number; data: CategoryUpdateDTO },
    mutationOptions?: Parameters<typeof mutation.mutateAsync>[1],
  ) => {
    const snapshot = session.getSnapshot();
    const currentInvocationId = ++invocationId.current;
    setErrorMessage(undefined);
    return mutation.mutateAsync(
      {
        invocationId: currentInvocationId,
        accountId: requireCurrentAccountId(queryClient),
        ...variables,
        sessionRevision: snapshot.token.revision,
        actorId: snapshot.actorId,
      },
      mutationOptions,
    );
  };

  return { mutateAsync, errorMessage, isPending: mutation.isPending };
}

function isInvalidResponseError(error: unknown): boolean {
  return isApiError(error) && error.kind === API_ERROR_KIND.invalidResponse;
}
