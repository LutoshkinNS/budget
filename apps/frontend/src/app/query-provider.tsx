import { type ReactNode, useEffect, useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";

import { createAuthDiagnostics } from "@/common/api/diagnostics/auth-diagnostics-bootstrap.ts";
import { createApiRuntime } from "@/common/api/runtime/api-runtime.ts";
import { ApiRuntimeContext } from "@/common/api/runtime/api-runtime-context.tsx";
import { Notifications, useNotifications } from "@/common/lib/notifications";
import { getSessionContext } from "@/modules/user";

export function QueryProvider({ children }: { children: ReactNode }) {
  const { notifications, addNotification, deleteNotification } =
    useNotifications();
  const [runtime] = useState(() => {
    const observer = createAuthDiagnostics();
    return createApiRuntime({
      fetch: (input, init) => globalThis.fetch(input, init),
      notifyError: addNotification,
      getSessionToken: (queryClient) =>
        getSessionContext(queryClient).getSnapshot().token,
      ...(observer ? { observer } : {}),
      captureMutationFeedback: (queryClient) => {
        const session = getSessionContext(queryClient);
        const token = session.getSnapshot().token;
        return () => session.isCurrent(token);
      },
    });
  });
  const ownerGeneration = useRef(0);

  useEffect(() => {
    ownerGeneration.current += 1;
    const generation = ownerGeneration.current;

    return () => {
      queueMicrotask(() => {
        if (ownerGeneration.current === generation) runtime.dispose();
      });
    };
  }, [runtime]);

  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={runtime.queryClient}>
        {children}
        <Notifications
          notifications={notifications}
          onClose={deleteNotification}
        />
      </QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
}
