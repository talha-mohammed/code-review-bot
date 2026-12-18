/**
 * Hidden marker on every review comment. Re-runs of the same commit
 * look for it so a second job does not post again. `post_review` and
 * `scripts/review-pull-request.ts` both use this string.
 */
export const REVIEW_MARKER = "<!-- code-review-bot -->";
