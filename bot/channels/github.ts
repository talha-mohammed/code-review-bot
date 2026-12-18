import {
  defaultGitHubPullRequestDispatch,
  githubChannel,
  type GitHubChannelOptions,
} from "@grok/agent-sdk/channels/github";
import { usesGitHubActionsToken } from "../lib/actions-runtime.js";
import { isAllowedBaseBranch } from "../lib/base-branches.js";

/**
 * Actions jobs authenticate with `GITHUB_TOKEN`. That token cannot be
 * combined with `cursorAccount`, which hosted deploys still use.
 */
function githubConnection(): Pick<GitHubChannelOptions, "cursorAccount" | "credentials"> {
  if (usesGitHubActionsToken()) {
    return {
      credentials: {
        token: { secretName: "GITHUB_TOKEN" },
      },
    };
  }
  return { cursorAccount: true };
}

const MAX_DIFF_CHARS = 150_000;

const REVIEW_ACTIONS = new Set([
  "opened",
  "synchronize",
  "ready_for_review",
]);

export default githubChannel({
  botName: "code-review-bot",
  // Repos come from serve `--repo` / deploy `repositories`, not hard-coded here.
  ...githubConnection(),
  deliverReplies: false,
  onComment: () => null,
  onPullRequest: (ctx, pr) => {
    if (pr.draft) {
      return null;
    }
    if (!REVIEW_ACTIONS.has(pr.action)) {
      return null;
    }
    if (!isAllowedBaseBranch(pr.baseRef)) {
      return null;
    }
    const dispatch = defaultGitHubPullRequestDispatch(ctx, pr);
    if (dispatch === null) {
      return null;
    }
    return {
      auth: dispatch.auth,
      title: `Review ${ctx.repository.fullName}#${pr.number}`,
      context: [
        `Review ${pr.url}.`,
        "Read pr/diff.patch once, then call post_review with pros, cons, mergeScore, and recommendation.",
      ],
      async workspaceFiles() {
        const octokit = await ctx.github.getOctokit();
        const pull = {
          owner: ctx.repository.owner,
          repo: ctx.repository.name,
          pull_number: pr.number,
        };
        const [meta, diff] = await Promise.all([
          octokit.rest.pulls.get(pull),
          octokit.rest.pulls.get({ ...pull, mediaType: { format: "diff" } }),
        ]);
        const text = typeof diff.data === "string" ? diff.data : "";
        return {
          "pr/diff.patch":
            text.length > MAX_DIFF_CHARS
              ? `${text.slice(0, MAX_DIFF_CHARS)}\n…[truncated]\n`
              : text,
          "pr/head.sha": meta.data.head.sha,
          "pr/meta.json": JSON.stringify(
            {
              title: meta.data.title,
              baseRef: meta.data.base.ref,
              headRef: meta.data.head.ref,
              author: meta.data.user?.login ?? null,
              additions: meta.data.additions,
              deletions: meta.data.deletions,
              changedFiles: meta.data.changed_files,
            },
            null,
            2,
          ),
        };
      },
    };
  },
});
