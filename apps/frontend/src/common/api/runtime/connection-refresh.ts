export const CONNECTION_REFRESH = {
  idle: "idle",
  waiting: "waiting",
  failed: "failed",
} as const;

export function createConnectionRefresh() {
  let session: object | undefined;
  let state: (typeof CONNECTION_REFRESH)[keyof typeof CONNECTION_REFRESH] =
    CONNECTION_REFRESH.idle;
  const listeners = new Set<() => void>();

  function publish() {
    listeners.forEach((listener) => listener());
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(current: object) {
      return session === current ? state : CONNECTION_REFRESH.idle;
    },
    start(current: object) {
      session = current;
      state = CONNECTION_REFRESH.waiting;
      publish();
    },
    finish(current: object, success: boolean) {
      if (session !== current) return;
      state = success ? CONNECTION_REFRESH.idle : CONNECTION_REFRESH.failed;
      publish();
    },
    clearFailure(current: object) {
      if (session !== current || state !== CONNECTION_REFRESH.failed) return;
      state = CONNECTION_REFRESH.idle;
      publish();
    },
  };
}

export type ConnectionRefresh = ReturnType<typeof createConnectionRefresh>;
