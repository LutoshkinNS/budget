export function matchesTransactionScope(
  response: unknown,
  accountId: number,
  transactionId?: number,
): boolean {
  if (typeof response !== "object" || response === null) return false;
  if (!("accountId" in response) || response.accountId !== accountId) {
    return false;
  }
  return (
    transactionId === undefined ||
    ("id" in response && response.id === transactionId)
  );
}
