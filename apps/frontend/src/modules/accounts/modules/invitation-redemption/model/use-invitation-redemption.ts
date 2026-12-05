import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  API_ERROR_KIND,
  getMutationFeedbackMessage,
  isApiError,
  isCancellationError,
} from "@/common/api/api-error.ts";
import {
  accountsRedeemInvitation,
  getAccountsListQueryKey,
  getAccountsRedeemInvitationMutationKey,
} from "@/common/api/generate/accounts/accounts.gen.ts";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import { createMutationErrorHandler } from "@/common/api/mutation-feedback.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { getSessionContext, type SessionToken, useMe } from "@/modules/user";

export const REDEEMING_PHASE = "redeeming";

type Phase =
  | "checking"
  | typeof REDEEMING_PHASE
  | "refreshing"
  | "error"
  | "complete";
type WorkflowOwner = {
  code: string;
  actorId: number | undefined;
  token: SessionToken | undefined;
  started: boolean;
  invocationId: number;
};

const redeemVariablesSchema = z.object({
  data: z.object({ code: z.string() }),
  invocationId: z.number().int(),
  actorId: z.number().int(),
  sessionRevision: z.number().int(),
});
type RedeemVariables = z.infer<typeof redeemVariablesSchema>;

export function useInvitationRedemption(code: string) {
  const queryClient = useQueryClient();
  const { transport } = useApiRuntime();
  const session = getSessionContext(queryClient);
  const owner = useRef<WorkflowOwner>({
    code,
    actorId: undefined,
    token: undefined,
    started: false,
    invocationId: 0,
  });
  const mounted = useRef(false);
  const nextInvocationId = useRef(0);
  const handledMutationId = useRef<number | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>("checking");
  const [message, setMessage] = useState<string>();
  const redeemedAccountId = useRef<number | undefined>(undefined);
  const completionOwner = useRef<WorkflowOwner | undefined>(undefined);
  const profileRetrying = useRef(false);
  const {
    data: me,
    isLoading,
    isError,
    isUnauthorized,
    error,
    refetch,
  } = useMe();
  const mutation = useMutation({
    mutationKey: getAccountsRedeemInvitationMutationKey(),
    mutationFn: ({ data }: RedeemVariables) =>
      accountsRedeemInvitation(data, {
        transport,
        responseRefinement: (response) =>
          typeof response === "object" &&
          response !== null &&
          "code" in response &&
          response.code === data.code,
      }),
    retry: false,
    meta: {
      handleError: createMutationErrorHandler(
        redeemVariablesSchema,
        (apiError, variables) => {
          const currentOwner = owner.current;
          if (
            !mounted.current ||
            currentOwner.invocationId !== variables.invocationId ||
            currentOwner.code !== variables.data.code ||
            currentOwner.actorId !== variables.actorId ||
            currentOwner.token?.revision !== variables.sessionRevision ||
            !currentOwner.token ||
            !session.isCurrent(currentOwner.token) ||
            session.getSnapshot().actorId !== variables.actorId
          ) {
            return false;
          }
          setMessage(getMutationFeedbackMessage(apiError));
          handledMutationId.current = variables.invocationId;
          return true;
        },
      ),
    },
    onMutate: (variables) => {
      const currentOwner = owner.current;
      return {
        token:
          currentOwner.invocationId === variables.invocationId
            ? currentOwner.token
            : undefined,
        invocationId: variables.invocationId,
        actorId: variables.actorId,
      };
    },
    onError: async (apiError, variables, context) => {
      if (
        !isApiError(apiError) ||
        apiError.kind !== API_ERROR_KIND.invalidResponse ||
        !context?.token ||
        context.invocationId !== variables.invocationId ||
        context.actorId !== variables.actorId ||
        !session.isCurrent(context.token)
      ) {
        return;
      }
      try {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: getAuthMeQueryKey(),
            exact: true,
          }),
          queryClient.invalidateQueries({
            queryKey: getAccountsListQueryKey(),
          }),
        ]);
      } catch {
        console.warn("Invalid invitation redemption recovery failed");
      }
    },
  });
  const isApplicable = useCallback(
    (
      workflowOwner: WorkflowOwner,
      actorId: number,
      token: NonNullable<ReturnType<typeof session.captureRead>>,
    ) => {
      return (
        owner.current === workflowOwner &&
        workflowOwner.code === code &&
        workflowOwner.actorId === actorId &&
        workflowOwner.token === token &&
        mounted.current &&
        session.isCurrent(token) &&
        session.getSnapshot().actorId === actorId
      );
    },
    [code, session],
  );

  const startRedemption = useCallback(
    async (
      actorId: number,
      token: NonNullable<ReturnType<typeof session.captureRead>>,
    ) => {
      if (
        owner.current.code !== code ||
        owner.current.actorId !== actorId ||
        owner.current.token !== token
      ) {
        owner.current = {
          code,
          actorId,
          token,
          started: false,
          invocationId: ++nextInvocationId.current,
        };
      }
      if (owner.current.started) return;
      const attemptOwner = owner.current;
      attemptOwner.started = true;
      handledMutationId.current = undefined;
      setPhase(REDEEMING_PHASE);
      setMessage(undefined);
      try {
        const response = await mutation.mutateAsync({
          data: { code },
          invocationId: attemptOwner.invocationId,
          actorId,
          sessionRevision: token.revision,
        });
        if (!isApplicable(attemptOwner, actorId, token)) return;
        redeemedAccountId.current = response.accountId;

        setPhase("refreshing");
        await queryClient.cancelQueries({
          queryKey: getAuthMeQueryKey(),
          exact: true,
        });
        if (!isApplicable(attemptOwner, actorId, token)) return;

        const refreshed = await refetch({ throwOnError: true });
        if (!isApplicable(attemptOwner, actorId, token)) return;
        const hasAccount = refreshed.data?.accounts.some(
          (account) => account.id === response.accountId,
        );
        if (!refreshed.isSuccess || !hasAccount) {
          throw new Error(
            "Приглашение принято, но обновить список счетов не удалось.",
          );
        }

        void queryClient.invalidateQueries({
          queryKey: getAccountsListQueryKey(),
        });
        if (!isApplicable(attemptOwner, actorId, token)) return;
        setPhase("complete");
        completionOwner.current = attemptOwner;
        return response.accountId;
      } catch (cause) {
        if (
          !isApplicable(attemptOwner, actorId, token) ||
          isCancellationError(cause)
        )
          return;
        if (handledMutationId.current !== attemptOwner.invocationId) {
          setMessage(
            cause instanceof Error
              ? cause.message
              : "Не удалось обработать приглашение.",
          );
        }
        handledMutationId.current = undefined;
        setPhase("error");
        attemptOwner.started = false;
        return undefined;
      }
    },
    [code, isApplicable, mutation, queryClient, refetch, session],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (isLoading || isError || isUnauthorized || !me) return;
    const token = session.captureRead();
    if (!token) return;
    if (
      owner.current.code === code &&
      owner.current.actorId === me.userId &&
      owner.current.token === token
    ) {
      return;
    }
    owner.current = {
      code,
      actorId: me.userId,
      token,
      started: false,
      invocationId: ++nextInvocationId.current,
    };
    redeemedAccountId.current = undefined;
    completionOwner.current = undefined;
    setMessage(undefined);
    setPhase("checking");
  }, [code, isError, isLoading, isUnauthorized, me, session]);

  useEffect(() => {
    if (phase !== "checking" || isUnauthorized || isLoading || !me) return;
    const token = session.captureRead();
    if (!token) return;
    void startRedemption(me.userId, token);
  }, [isError, isLoading, isUnauthorized, me, phase, session, startRedemption]);

  async function retryProfile() {
    const current = me;
    const token = session.captureRead();
    if (!current || !token || profileRetrying.current) return;
    const currentOwner = owner.current;
    profileRetrying.current = true;
    setMessage(undefined);
    setPhase("refreshing");
    try {
      const refreshed = await refetch({ throwOnError: true });
      if (!isApplicable(currentOwner, current.userId, token)) return;
      const accountId = redeemedAccountId.current;
      if (
        refreshed.isSuccess &&
        accountId !== undefined &&
        refreshed.data.accounts.some((account) => account.id === accountId)
      ) {
        completionOwner.current = currentOwner;
        setPhase("complete");
        return;
      }
      setMessage("Счёт ещё не появился в обновлённом профиле.");
      setPhase("error");
    } catch (cause) {
      if (isApplicable(currentOwner, current.userId, token)) {
        setMessage(
          cause instanceof Error
            ? cause.message
            : "Не удалось обновить профиль.",
        );
        setPhase("error");
      }
    } finally {
      profileRetrying.current = false;
    }
  }

  return {
    phase,
    message,
    isLoading,
    isError,
    isUnauthorized,
    hasUsableMe: me !== null,
    error,
    isRefreshError: redeemedAccountId.current !== undefined,
    isCompletionCurrent: () => {
      const completed = completionOwner.current;
      return (
        completed !== undefined &&
        completed.actorId !== undefined &&
        completed.token !== undefined &&
        isApplicable(completed, completed.actorId, completed.token)
      );
    },
    refetch,
    retry: () => {
      const current = me;
      const token = session.captureRead();
      if (!current || !token || owner.current.started) return;
      if (redeemedAccountId.current) {
        void retryProfile();
        return;
      }
      void startRedemption(current.userId, token);
    },
  };
}
