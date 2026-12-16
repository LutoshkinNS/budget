import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { reportAuthDiagnostic } from "@/common/api/diagnostics/auth-diagnostic-journal.ts";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import { getSessionContext, useMe } from "@/modules/user";

import { AppPending } from "../app-pending.tsx";

import styles from "./auth-loading-boundary.module.css";

const AUTH_LOAD_TIMEOUT_MS = 12_000;

type AuthLoadingBoundaryProps = {
  children: React.ReactNode;
};

export function AuthLoadingBoundary({ children }: AuthLoadingBoundaryProps) {
  const {
    data,
    isPending,
    isPaused,
    isFetching,
    isError,
    isUnauthorized,
    error,
    refetch,
  } = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = getSessionContext(queryClient);
  const redirectStartedRef = useRef(false);
  const retryingRef = useRef(false);
  const mountedRef = useRef(false);
  const [authTimedOut, setAuthTimedOut] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (data && isFetching && !isError) {
      reportAuthDiagnostic("auth_status_visible");
      return () => reportAuthDiagnostic("auth_status_hidden");
    }
    return undefined;
  }, [data, isError, isFetching]);

  useEffect(() => {
    if (isUnauthorized && !redirectStartedRef.current) {
      redirectStartedRef.current = true;
      reportAuthDiagnostic("auth_redirect_started", { reason: "unauthorized" });
      void navigate({ to: "/login", replace: true });
    }
  }, [isUnauthorized, navigate]);

  useEffect(() => {
    if (!isPending || authTimedOut) return;
    const timeoutId = window.setTimeout(() => {
      reportAuthDiagnostic("auth_check_timeout", { reason: "timeout" });
      setAuthTimedOut(true);
    }, AUTH_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [authTimedOut, isPending]);

  async function retryCheck() {
    if (retryingRef.current) return;
    retryingRef.current = true;
    const token = session.getSnapshot().token;
    try {
      await queryClient.cancelQueries({
        queryKey: getAuthMeQueryKey(),
        exact: true,
      });
      if (!mountedRef.current || !session.isCurrent(token)) return;
      setAuthTimedOut(false);
      void refetch({ cancelRefetch: false });
    } finally {
      retryingRef.current = false;
    }
  }

  if (isUnauthorized) return <AppPending />;
  if (data) {
    return (
      <>
        <div className={styles.refreshSlot}>
          {isError && (
            <div className={styles.refreshStatus} role="status">
              <span>Не удалось обновить данные авторизации.</span>
              <button type="button" onClick={() => void retryCheck()}>
                Повторить
              </button>
            </div>
          )}
          {!isError && isFetching && (
            <div className={styles.refreshStatus} role="status">
              Обновляем данные авторизации…
            </div>
          )}
        </div>
        {children}
      </>
    );
  }
  if (isError) {
    return (
      <section className={styles.error} aria-labelledby="auth-error-title">
        <h1 id="auth-error-title">Не удалось проверить вход</h1>
        <p role="alert">{error?.message ?? "Повторите запрос."}</p>
        <button type="button" onClick={() => void retryCheck()}>
          Повторить
        </button>
      </section>
    );
  }
  if (isPending && isPaused) {
    return (
      <section className={styles.error} aria-label="Проверка входа">
        <p role="status">Проверка входа ожидает подключения.</p>
        <button type="button" onClick={() => void retryCheck()}>
          Повторить
        </button>
      </section>
    );
  }
  if (isPending && authTimedOut) {
    return (
      <section className={styles.error} aria-label="Проверка входа">
        <p role="status">Проверка входа занимает больше времени, чем обычно.</p>
        <button type="button" onClick={() => void retryCheck()}>
          Повторить
        </button>
      </section>
    );
  }
  return <AppPending />;
}
