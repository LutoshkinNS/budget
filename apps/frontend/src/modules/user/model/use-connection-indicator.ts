import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import { reportAuthDiagnostic } from "@/common/api/diagnostics/auth-diagnostic-journal.ts";
import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import { useApiRuntime } from "@/common/api/runtime/api-runtime-context.tsx";
import { CONNECTION_REFRESH } from "@/common/api/runtime/connection-refresh.ts";
import { useNotifications } from "@/common/lib/notifications";

import { getSessionContext } from "./session-context.ts";

const WAIT_DELAY_MS = 500;
const SUCCESS_DURATION_MS = 2_000;
const NOTIFICATION_ID = "connection-indicator";

export const INDICATOR_STATE = {
  hidden: "hidden",
  waiting: "waiting",
  success: "success",
  failed: "failed",
} as const;
type IndicatorState = (typeof INDICATOR_STATE)[keyof typeof INDICATOR_STATE];

export type ConnectionIndicatorProps = {
  fetching: boolean;
  failed: boolean;
  paused: boolean;
  retry: () => Promise<unknown>;
};

const subscribeToNothing = () => () => {};

export function useConnectionIndicator({
  fetching,
  failed,
  paused,
  retry,
}: ConnectionIndicatorProps) {
  const { connectionRefresh } = useApiRuntime();
  const client = useQueryClient();
  const session = getSessionContext(client).getSnapshot().token;
  const refresh = useSyncExternalStore(
    connectionRefresh?.subscribe ?? subscribeToNothing,
    () => connectionRefresh?.getSnapshot(session) ?? CONNECTION_REFRESH.idle,
    () => CONNECTION_REFRESH.idle,
  );
  const { addNotification, deleteNotification } = useNotifications();
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [needsRecovery, setNeedsRecovery] = useState(() => !navigator.onLine);
  const [state, setState] = useState<IndicatorState>(INDICATOR_STATE.hidden);
  const shownWaiting = useRef(false);
  const profileCount =
    client.getQueryState(getAuthMeQueryKey())?.dataUpdateCount ?? 0;
  const period = useRef({
    session,
    count: profileCount,
    profile: false,
    refresh: false,
  });
  const retrying = useRef(false);
  const recoveryRef = useRef(needsRecovery || failed);
  useEffect(() => {
    recoveryRef.current = needsRecovery || failed;
  }, [needsRecovery, failed]);
  const waiting =
    !offline && (fetching || paused || refresh === CONNECTION_REFRESH.waiting);
  const problem =
    offline || needsRecovery || failed || refresh === CONNECTION_REFRESH.failed;

  const retryCheck = useCallback(async () => {
    if (retrying.current) return;
    retrying.current = true;
    try {
      await retry();
    } finally {
      retrying.current = false;
    }
  }, [retry]);

  const retryRef = useRef(retryCheck);
  useEffect(() => {
    retryRef.current = retryCheck;
  }, [retryCheck]);

  useEffect(() => {
    const onOffline = () => {
      setOffline(true);
      setNeedsRecovery(true);
    };
    const onOnline = () => {
      setOffline(false);
      void retryRef.current();
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const current = getSessionContext(client).getSnapshot().token;
      if (
        connectionRefresh?.getSnapshot(current) === CONNECTION_REFRESH.failed ||
        recoveryRef.current
      ) {
        void retryRef.current();
      } else {
        void client.refetchQueries(
          {
            queryKey: getAuthMeQueryKey(),
            exact: true,
            stale: true,
            type: "active",
          },
          { cancelRefetch: false },
        );
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      deleteNotification(NOTIFICATION_ID);
    };
  }, [client, connectionRefresh, deleteNotification]);

  useEffect(() => {
    const current = period.current;
    if (current.session !== session) {
      period.current = {
        session,
        count: profileCount,
        profile: false,
        refresh: false,
      };
      shownWaiting.current = false;
      setState(INDICATOR_STATE.hidden);
      return;
    }
    if (waiting) {
      current.profile ||= fetching || paused;
      current.refresh ||= refresh === CONNECTION_REFRESH.waiting;
    }
    const profileAccepted = profileCount > current.count && !failed && !paused;
    const refreshAccepted =
      current.refresh &&
      !current.profile &&
      refresh === CONNECTION_REFRESH.idle;
    if (profileAccepted && !offline) {
      setNeedsRecovery(false);
      connectionRefresh?.clearFailure(session);
    }
    if (offline || (!waiting && problem)) {
      setState(INDICATOR_STATE.failed);
      return;
    }
    if (waiting) {
      setState((previous) =>
        previous === INDICATOR_STATE.success
          ? INDICATOR_STATE.hidden
          : previous,
      );
      return;
    }
    const confirmed = profileAccepted || refreshAccepted;
    period.current = {
      session,
      count: profileCount,
      profile: false,
      refresh: false,
    };
    if (confirmed && shownWaiting.current) {
      shownWaiting.current = false;
      setState(INDICATOR_STATE.success);
      return;
    }
    shownWaiting.current = false;
    setState((previous) =>
      confirmed && previous === INDICATOR_STATE.failed
        ? INDICATOR_STATE.success
        : previous === INDICATOR_STATE.waiting ||
            (!problem && previous === INDICATOR_STATE.failed)
          ? INDICATOR_STATE.hidden
          : previous,
    );
    return undefined;
  }, [
    waiting,
    problem,
    offline,
    fetching,
    paused,
    refresh,
    failed,
    profileCount,
    session,
    connectionRefresh,
  ]);

  useEffect(() => {
    if (!waiting) return;
    const timeout = window.setTimeout(() => {
      shownWaiting.current = true;
      setState(INDICATOR_STATE.waiting);
    }, WAIT_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [waiting, session]);

  useEffect(() => {
    if (state !== INDICATOR_STATE.success) return;
    const timeout = window.setTimeout(
      () => setState(INDICATOR_STATE.hidden),
      SUCCESS_DURATION_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [state]);

  useEffect(() => {
    if (state !== INDICATOR_STATE.waiting) return;
    reportAuthDiagnostic("auth_status_visible");
    return () => reportAuthDiagnostic("auth_status_hidden");
  }, [state]);

  useEffect(() => {
    if (state !== INDICATOR_STATE.failed) deleteNotification(NOTIFICATION_ID);
  }, [state, offline, deleteNotification]);

  useEffect(
    () => () => deleteNotification(NOTIFICATION_ID),
    [offline, deleteNotification],
  );

  return {
    state,
    offline,
    showNotification: () =>
      addNotification({
        id: NOTIFICATION_ID,
        title: "Не удалось проверить соединение",
        message: offline
          ? "Подключение к сети потеряно."
          : "Проверка авторизации временно недоступна.",
        action: {
          label: "Повторить",
          onClick: () => {
            deleteNotification(NOTIFICATION_ID);
            void retryRef.current();
          },
        },
      }),
  };
}
