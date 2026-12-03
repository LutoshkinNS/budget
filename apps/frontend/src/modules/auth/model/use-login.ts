import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  API_ERROR_KIND,
  ApiError,
  getMutationFeedbackMessage,
  normalizeApiError,
} from "@/common/api/api-error.ts";
import { authLogin } from "@/common/api/generate/authentication/authentication.gen.ts";
import {
  LoginRequestDTO,
} from "@/common/api/generate/model";
import { createMutationErrorHandler } from "@/common/api/mutation-feedback.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { getSessionContext, type SessionToken } from "@/modules/user";

import { authSuccessResponseSchema } from "./auth-success-response.ts";
import { reconcileAuthMeAfterFailure } from "./reconcile-auth-me-after-failure.ts";
import type { LoginData } from "./types.ts";

const loginMutationVariablesSchema = z.object({ data: LoginRequestDTO });

type LoginOwner = {
  active: boolean;
  token: SessionToken | null;
};

export type LoginResult =
  | { status: "accepted"; token: SessionToken }
  | { status: "failed"; error: Error }
  | { status: "obsolete" };

export function useLogin() {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  const ownerRef = useRef<LoginOwner | null>(null);
  const lockRef = useRef(false);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const mutation = useMutation({
    mutationFn: ({ data }: { data: LoginData }) =>
      authLogin(
        {
          id: data.id,
          first_name: data.first_name,
          auth_date: data.auth_date,
          hash: data.hash,
          ...(data.last_name === undefined
            ? {}
            : { last_name: data.last_name }),
          ...(data.username === undefined ? {} : { username: data.username }),
          ...(data.photo_url === undefined
            ? {}
            : { photo_url: data.photo_url }),
        },
        {
          transport,
          responseRefinement: (response) =>
            authSuccessResponseSchema.safeParse(response).success,
        },
      ),
    retry: false,
    meta: {
      handleError: createMutationErrorHandler(
        loginMutationVariablesSchema,
        (apiError) => {
          const owner = ownerRef.current;
          if (!owner?.active || !owner.token || !session.isCurrent(owner.token)) {
            return false;
          }
          setError(apiError);
          return true;
        },
      ),
    },
  });

  useEffect(() => {
    const owner: LoginOwner = { active: true, token: null };
    ownerRef.current = owner;
    return () => {
      owner.active = false;
      if (owner.token) {
        session.apply(owner.token, { type: "login-abandoned" });
      }
      if (ownerRef.current === owner) ownerRef.current = null;
    };
  }, [session]);

  async function runLogin(
    send: () => Promise<unknown>,
    directFailure = false,
  ): Promise<LoginResult> {
    const owner = ownerRef.current;
    if (!owner?.active || lockRef.current) return { status: "obsolete" };

    lockRef.current = true;
    setIsPending(true);
    setError(null);
    const token = session.beginCommand("login");
    owner.token = token;

    try {
      await queryClient.cancelQueries();
      if (!owner.active || !session.isCurrent(token)) {
        return { status: "obsolete" };
      }
      queryClient.removeQueries();
      if (!owner.active || !session.isCurrent(token)) {
        return { status: "obsolete" };
      }

      await send();
      if (!owner.active || !session.isCurrent(token)) {
        return { status: "obsolete" };
      }
      const acceptedToken = session.apply(token, { type: "login-success" });
      if (!acceptedToken) return { status: "obsolete" };
      owner.token = null;
      return { status: "accepted", token: acceptedToken };
    } catch (cause) {
      if (!owner.active || !session.isCurrent(token)) {
        return { status: "obsolete" };
      }
      const failure = normalizeApiError(cause);
      const currentToken = session.apply(token, { type: "login-failure" });
      owner.token = null;
      if (
        failure.kind === API_ERROR_KIND.invalidResponse &&
        currentToken !== null
      ) {
        await reconcileAuthMeAfterFailure(queryClient, session, currentToken);
      }
      if (directFailure && owner.active && ownerRef.current === owner) {
        setError(failure);
      }
      return currentToken
        ? { status: "failed", error: failure }
        : { status: "obsolete" };
    } finally {
      lockRef.current = false;
      if (owner.active && ownerRef.current === owner) setIsPending(false);
    }
  }

  async function login(data: LoginData): Promise<LoginResult> {
    const validation = LoginRequestDTO.safeParse(data);
    if (!validation.success) {
      const failure = new Error(z.prettifyError(validation.error));
      setError(failure);
      return { status: "failed", error: failure };
    }
    return runLogin(() => mutation.mutateAsync({ data: validation.data }));
  }

  async function devLogin(): Promise<LoginResult> {
    return runLogin(() =>
      transport.requestValidated(
        "/api/v1/auth/dev-login",
        { method: "GET", refreshUnauthorized: false },
        authSuccessResponseSchema,
      ),
      true,
    );
  }

  const errorMessage =
    error instanceof ApiError
      ? getMutationFeedbackMessage(error)
      : error?.message;

  return { login, devLogin, isPending, error, errorMessage };
}
