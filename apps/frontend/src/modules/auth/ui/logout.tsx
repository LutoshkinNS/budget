import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { reportAuthDiagnostic } from "@/common/api/diagnostics/auth-diagnostic-journal.ts";
import { PendingRegion } from "@/common/ui/pending-region/pending-region.tsx";
import { getSessionContext } from "@/modules/user";

import { useLogout } from "../model/use-logout.ts";

export function Logout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { logout, isPending, errorMessage } = useLogout();

  async function handleLogout() {
    const result = await logout();
    if (
      result.status === "accepted" &&
      getSessionContext(queryClient).isCurrent(result.token)
    ) {
      reportAuthDiagnostic("auth_redirect_started", {
        reason: "user_action",
      });
      await navigate({ to: "/login" });
    }
  }

  return (
    <PendingRegion pending={isPending} label="Выполняется выход" compact>
      <div>
        <button type="button" disabled={isPending} onClick={handleLogout}>
          Выйти
        </button>
        {errorMessage && <p role="alert">{errorMessage}</p>}
      </div>
    </PendingRegion>
  );
}
