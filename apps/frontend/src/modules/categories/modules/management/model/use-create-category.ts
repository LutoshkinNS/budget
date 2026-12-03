import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  API_ERROR_KIND,
} from "@/common/api/api-error.ts";
import {
  categoriesCreate,
  getCategoriesCreateMutationKey,
} from "@/common/api/generate/categories/categories.gen.ts";
import { CategoryCreateDTO } from "@/common/api/generate/model";
import { BusinessErrorCodeDTO } from "@/common/api/generate/model/businessErrorCodeDTO.ts";
import {
  createMutationErrorHandler,
} from "@/common/api/mutation-feedback.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { errorHandler } from "@/common/lib/error-handler/error-handler.ts";
import {
  getCurrentAccountIdSnapshot,
  getCurrentUserIdSnapshot,
  getSessionContext,
  requireCurrentAccountId,
} from "@/modules/user";

import { invalidateCategories } from "../../../model/category-cache.ts";

import { matchesCategoryScope } from "./matches-category-scope.ts";

export type CategoryCreateData = Omit<CategoryCreateDTO, "type"> & {
  type?: CategoryCreateDTO["type"] | undefined;
};

const categoryCreateVariablesSchema = z.object({
  invocationId: z.number().int(),
  accountId: z.number().int(),
  data: CategoryCreateDTO,
  sessionRevision: z.number().int(),
  actorId: z.number().int().nullable(),
});
type CategoryCreateVariables = z.infer<typeof categoryCreateVariablesSchema>;

export function useCreateCategory() {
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
    mutationKey: getCategoriesCreateMutationKey(),
    mutationFn: ({ accountId, data }: CategoryCreateVariables) =>
      categoriesCreate(accountId, data, {
        transport,
        responseRefinement: (response) =>
          matchesCategoryScope(response, accountId),
      }),
    meta: {
      handleError: createMutationErrorHandler(
        categoryCreateVariablesSchema,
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
    onError: (error, variables) => {
      if (
        !isInvalidResponseError(error) ||
        session.getSnapshot().token.revision !== variables.sessionRevision
      ) {
        return;
      }
      void invalidateCategories(queryClient, variables.accountId).catch(() => {
        console.warn("Invalid category response recovery failed");
      });
    },
    onSuccess: (_data, variables) => {
      if (
        session.getSnapshot().token.revision !== variables.sessionRevision ||
        session.getSnapshot().actorId !== variables.actorId
      ) {
        return;
      }
      void invalidateCategories(queryClient, variables.accountId);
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

    const currentInvocationId = ++invocationId.current;
    setErrorMessage(undefined);
    const snapshot = session.getSnapshot();
    return mutation.mutateAsync({
      invocationId: currentInvocationId,
      accountId: requireCurrentAccountId(queryClient),
      data: {
        ...validateResult.data,
        iconKey: validateResult.data.iconKey ?? null,
      },
      sessionRevision: snapshot.token.revision,
      actorId: snapshot.actorId,
    });
  };

  return {
    createCategory,
    errorMessage,
    isPending: mutation.isPending,
    isError: mutation.isError,
  };
}

function isInvalidResponseError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    error.kind === API_ERROR_KIND.invalidResponse
  );
}
