import { describe, expect, it, vi } from "vitest";

import { isCancellationError } from "@/common/api/api-error";
import { SuccessResponseDTO } from "@/common/api/generate/model";
import { createApiRuntime } from "@/common/api/runtime/api-runtime";
import { deferred } from "@/common/api/tests/deferred";

import { getSessionContext } from "../session-context";

const PATH = {
  transaction: "/api/v1/accounts/42/transactions",
  refresh: "/api/v1/auth/refresh",
} as const;
const METHOD = { post: "POST" } as const;
const STATUS = { unauthorized: 401 } as const;
const TRANSITION = {
  logout: "logout",
  login: "login",
  roundTrip: "round-trip",
} as const;
const STAGE = { response: "response", refresh: "refresh" } as const;
const BODY = JSON.stringify({ amount: 25, categoryId: 7 });

for (const stage of Object.values(STAGE)) {
  describe(`session authority while awaiting ${stage}`, () => {
    it.each(Object.values(TRANSITION))(
      "never replays a signal-less POST after %s",
      async (transition) => {
        const original = deferred<Response>();
        const refresh = deferred<Response>();
        const enteredRefresh = deferred<void>();
        let refreshes = 0;
        let posts = 0;
        const fetchImpl = vi.fn<typeof fetch>(async (url) => {
          if (url === PATH.refresh) {
            refreshes++;
            enteredRefresh.resolve();
            return refresh.promise;
          }
          posts++;
          return posts === 1
            ? original.promise
            : Response.json({ success: true });
        });
        const runtime = createApiRuntime({
          fetch: fetchImpl,
          notifyError: vi.fn(),
          getSessionToken: (client) =>
            getSessionContext(client).getSnapshot().token,
        });
        const client = runtime.queryClient;
        const session = getSessionContext(client);
        session.apply(session.getSnapshot().token, {
          type: "me-valid",
          actorId: 1,
        });
        const transport = runtime.transport;
        const pending = transport
          .requestValidated(
            PATH.transaction,
            { method: METHOD.post, body: BODY },
            SuccessResponseDTO,
          )
          .catch((error: unknown) => error);
        try {
          if (stage === STAGE.refresh) {
            original.resolve(
              Response.json({}, { status: STATUS.unauthorized }),
            );
            await enteredRefresh.promise;
          }
          if (transition === TRANSITION.logout) {
            const token = session.beginCommand(TRANSITION.logout);
            session.apply(token, { type: "logout-success" });
          } else {
            const token = session.beginCommand(TRANSITION.login);
            session.apply(token, { type: "login-success" });
            session.apply(session.getSnapshot().token, {
              type: "me-valid",
              actorId: 2,
            });
            if (transition === TRANSITION.roundTrip) {
              const next = session.beginCommand(TRANSITION.login);
              session.apply(next, { type: "login-success" });
              session.apply(session.getSnapshot().token, {
                type: "me-valid",
                actorId: 1,
              });
            }
          }
          original.resolve(Response.json({}, { status: STATUS.unauthorized }));
          refresh.resolve(Response.json({ success: true }));
          expect(isCancellationError(await pending)).toBe(true);
          expect(posts).toBe(1);
          expect(refreshes).toBe(stage === STAGE.refresh ? 1 : 0);
          const newRequest = transport.requestValidated(
            PATH.transaction,
            { method: METHOD.post, body: BODY },
            SuccessResponseDTO,
          );
          await expect(newRequest).resolves.toEqual({ success: true });
          expect(posts).toBe(2);
        } finally {
          original.resolve(Response.json({}, { status: STATUS.unauthorized }));
          refresh.resolve(Response.json({ success: true }));
          await pending;
          runtime.dispose();
          client.clear();
        }
      },
    );
  });
}
