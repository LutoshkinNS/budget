import { type ReactElement, type ReactNode, Suspense } from "react";
import {
  type AnyRouter,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";

import { lazyDevComponent } from "@/common/lib/lazyDevComponent";
import { NotificationsProvider } from "@/common/lib/notifications";

import { routeTree } from "./routes/routeTree.gen";
import { AppPending } from "./app-pending.tsx";
import { QueryProvider } from "./query-provider.tsx";

const router = createRouter({
  routeTree,
  InnerWrap: RouterStartup,
  defaultPendingComponent: AppPending,
  defaultPendingMs: 0,
  defaultPendingMinMs: 0,
});

const ReactQueryDevtools = lazyDevComponent(
  () => import("@tanstack/react-query-devtools"),
  (module) => module.ReactQueryDevtools,
);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function App() {
  return (
    <NotificationsProvider>
      <QueryProvider>
        <RouterProvider router={router} />
        {ReactQueryDevtools && (
          <Suspense fallback={null}>
            <ReactQueryDevtools />
          </Suspense>
        )}
      </QueryProvider>
    </NotificationsProvider>
  );
}

function RouterStartup({ children }: { children: ReactNode }): ReactElement {
  const isInitialLoad = useRouterState<AnyRouter, boolean>({
    select: (state) => state.matches.length === 0,
  });

  return (
    <>
      {isInitialLoad && <AppPending />}
      {children}
    </>
  );
}

export default App;
