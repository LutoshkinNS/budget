import { accountKeys } from "@/common/api/cache/account-query-keys";

export const memberKeys = {
  all: (accountId: number) =>
    [...accountKeys.root(accountId), "members"] as const,
};
