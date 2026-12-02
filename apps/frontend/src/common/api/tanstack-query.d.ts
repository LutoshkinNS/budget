import "@tanstack/react-query";

declare module "@tanstack/react-query" {
  interface Register {
    defaultError: unknown;
    queryMeta: Record<string, unknown> & {
      queryErrorNotification?: false;
    };
  }
}
