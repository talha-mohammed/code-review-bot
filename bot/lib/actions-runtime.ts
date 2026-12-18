/** Env var the GitHub Action sets on the review server process. */
export const GITHUB_ACTIONS_RUNTIME_ENV = "CODE_REVIEW_BOT_RUNTIME";

/** Value of {@link GITHUB_ACTIONS_RUNTIME_ENV} while the Action is serving. */
export const GITHUB_ACTIONS_RUNTIME = "github-actions";

/**
 * True only for the review server the GitHub Action starts.
 * Hosted deploys leave the variable unset and keep `cursorAccount`.
 */
export function usesGitHubActionsToken(): boolean {
  return process.env[GITHUB_ACTIONS_RUNTIME_ENV] === GITHUB_ACTIONS_RUNTIME;
}
