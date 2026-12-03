import type { QueryClient } from "@tanstack/react-query";

import { getAuthMeQueryKey } from "@/common/api/generate/authentication/authentication.gen.ts";
import type { SessionContext, SessionToken } from "@/modules/user";

export async function reconcileAuthMeAfterFailure(
  queryClient: QueryClient,
  session: SessionContext,
  failureToken: SessionToken,
): Promise<void> {
  if (
    !session.isCurrent(failureToken) ||
    session.captureRead() !== failureToken
  ) {
    return;
  }

  try {
    await queryClient.invalidateQueries({
      queryKey: getAuthMeQueryKey(),
      exact: true,
    });
  } catch {
    console.warn("Auth profile recovery failed");
  }
}
