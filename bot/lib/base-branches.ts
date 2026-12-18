/**
 * Allowed PR base branches. Override with REVIEW_BASE_BRANCHES
 * (comma-separated). Default: main, master.
 */
export function allowedBaseBranches(): Set<string> {
  const raw = process.env.REVIEW_BASE_BRANCHES?.trim();
  if (raw === undefined || raw === "") {
    return new Set(["main", "master"]);
  }
  return new Set(
    raw
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0),
  );
}

export function isAllowedBaseBranch(baseRef: string): boolean {
  return allowedBaseBranches().has(baseRef);
}
