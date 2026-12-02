export function matchesCategoryScope(
  response: unknown,
  accountId: number,
  categoryId?: number,
): boolean {
  if (typeof response !== "object" || response === null) return false;
  if (!("accountId" in response) || response.accountId !== accountId) {
    return false;
  }
  return (
    categoryId === undefined || ("id" in response && response.id === categoryId)
  );
}
