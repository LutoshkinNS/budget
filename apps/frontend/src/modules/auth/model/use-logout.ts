import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  API_ERROR_KIND,
  ApiError,
  getMutationFeedbackMessage,
  normalizeApiError,
} from "@/common/api/api-error.ts";
import {
  authLogout,
  getAuthMeQueryKey,
  useAuthLogout,
} from "@/common/api/generate/authentication/authentication.gen.ts";
import { createMutationErrorHandler } from "@/common/api/mutation-feedback.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { getSessionContext, type SessionToken } from "@/modules/user";

import { authSuccessResponseSchema } from "./auth-success-response.ts";
import { reconcileAuthMeAfterFailure } from "./reconcile-auth-me-after-failure.ts";

type LogoutOwner = { active: boolean; token: SessionToken | null };

export type LogoutResult =
  | { status: "accepted"; token: SessionToken }
  | { status: "failed"; error: Error }
  | { status: "obsolete" };

export function useLogout() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  const lockRef = useRef(false);
  const ownerRef = useRef<LogoutOwner | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const mutation = useAuthLogout({
    request: { transport },
    mutation: {
      retry: false,
      mutationFn: () =>
        authLogout({
          transport,
          responseRefinement: (response) =>
            authSuccessResponseSchema.safeParse(response).success,
        }),
      meta: {
        handleError: createMutationErrorHandler(z.undefined(), (apiError) => {
          const owner = ownerRef.current;
          if (!owner?.active || !owner.token || !session.isCurrent(owner.token)) {
            return false;
          }
          setError(apiError);
          return true;
        }),
      },
    },
  });

  useEffect(() => {
    const owner = { active: true, token: null };
    ownerRef.current = owner;
    return () => {
      owner.active = false;
      if (ownerRef.current === owner) ownerRef.current = null;
    };
  }, []);

  async function logout(): Promise<LogoutResult> {
    const owner = ownerRef.current;
    if (!owner?.active || lockRef.current) return { status: "obsolete" };
    lockRef.current = true;
    setIsPending(true);
    setError(null);
    const token = session.beginCommand("logout");
    owner.token = token;

    try {
      await queryClient.cancelQueries({ queryKey: getAuthMeQueryKey() });
      if (!session.isCurrent(token)) return { status: "obsolete" };

      await mutation.mutateAsync();
      if (!session.isCurrent(token)) return { status: "obsolete" };

      const acceptedToken = session.apply(token, { type: "logout-success" });
      if (!acceptedToken) return { status: "obsolete" };
      owner.token = null;
      queryClient.clear();
      return { status: "accepted", token: acceptedToken };
    } catch (cause) {
      if (!session.isCurrent(token)) return { status: "obsolete" };
      const failure = normalizeApiError(cause);
      const acceptedToken = session.apply(token, { type: "logout-failure" });
      if (!acceptedToken) return { status: "obsolete" };
      owner.token = null;
      if (failure.kind === API_ERROR_KIND.invalidResponse) {
        await reconcileAuthMeAfterFailure(queryClient, session, acceptedToken);
      }
      return { status: "failed", error: failure };
    } finally {
      lockRef.current = false;
      if (owner.active && ownerRef.current === owner) setIsPending(false);
    }
  }

  const errorMessage =
    error instanceof Error
      ? error instanceof ApiError
        ? getMutationFeedbackMessage(error)
        : error.message
      : undefined;

  return { logout, isPending, error, errorMessage };
}
