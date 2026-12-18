import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseGitHubPrContinuationKey } from "@grok/agent-sdk/channels/github";
import { defineTool, type ToolContext } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { REVIEW_MARKER } from "../lib/review-marker.js";

const SHA = /^[0-9a-f]{40}$/i;

const recommendation = z.enum(["merge", "needs_work", "reject"]);

type Recommendation = z.infer<typeof recommendation>;

export default defineTool({
  description:
    "Post the PR review comment (pros, cons, merge score). Call once per review.",
  effect: "idempotent",
  inputSchema: z.object({
    pros: z
      .array(z.string().min(1).max(280))
      .min(1)
      .max(8)
      .describe("Concrete strengths of the change."),
    cons: z
      .array(z.string().min(1).max(280))
      .max(8)
      .describe("Risks, gaps, or blockers. Empty when none."),
    mergeScore: z
      .number()
      .int()
      .min(0)
      .max(10)
      .describe("0–10 merge readiness score."),
    recommendation: recommendation.describe(
      "merge | needs_work | reject based on the score and cons.",
    ),
    rationale: z
      .string()
      .min(1)
      .max(280)
      .describe("One short sentence explaining the recommendation."),
  }),
  async execute(input, ctx) {
    if (ctx.session.purpose === "eval") {
      return {
        posted: false,
        reason: "eval" as const,
        mergeScore: input.mergeScore,
        recommendation: input.recommendation,
      };
    }

    const ref = parseGitHubPrContinuationKey(ctx.session.continuationKey ?? "");
    if (ref === undefined) {
      throw new Error("post_review requires a GitHub pull request session");
    }

    const headSha = (await readFile(join(ctx.workspaceDir, "pr/head.sha"), "utf8")).trim();
    if (!SHA.test(headSha)) {
      throw new Error("missing or invalid pr/head.sha");
    }

    const dedupeKey = `review-posted:${ref.owner}/${ref.repo}#${ref.number}@${headSha}`;
    const existing = await ctx.host.kv.get(dedupeKey);
    if (existing !== undefined) {
      return alreadyPosted(ref, urlFromKv(existing), input);
    }

    const octokit = await ctx.host.github.getOctokit();
    const priorUrl = await findReviewUrl(octokit, ref, headSha);
    if (priorUrl !== undefined) {
      await ctx.host.kv.put(dedupeKey, {
        postedAt: Date.now(),
        url: priorUrl,
        mergeScore: input.mergeScore,
        recommendation: input.recommendation,
      });
      return alreadyPosted(ref, priorUrl, input);
    }

    const response = await octokit.rest.pulls.createReview({
      owner: ref.owner,
      repo: ref.repo,
      pull_number: ref.number,
      commit_id: headSha,
      body: reviewBody(input),
      event: "COMMENT",
    });

    await ctx.host.kv.put(dedupeKey, {
      postedAt: Date.now(),
      url: response.data.html_url,
      mergeScore: input.mergeScore,
      recommendation: input.recommendation,
    });

    return {
      posted: true,
      pr: `${ref.owner}/${ref.repo}#${ref.number}`,
      url: response.data.html_url,
      mergeScore: input.mergeScore,
      recommendation: input.recommendation,
    };
  },
});

function urlFromKv(existing: unknown): string | null {
  if (
    existing === null ||
    typeof existing !== "object" ||
    Array.isArray(existing) ||
    !("url" in existing)
  ) {
    return null;
  }
  return typeof existing.url === "string" ? existing.url : null;
}

function alreadyPosted(
  ref: { owner: string; repo: string; number: number },
  url: string | null,
  input: { mergeScore: number; recommendation: Recommendation },
) {
  return {
    posted: false,
    reason: "already_posted" as const,
    pr: `${ref.owner}/${ref.repo}#${ref.number}`,
    url,
    mergeScore: input.mergeScore,
    recommendation: input.recommendation,
  };
}

type ReviewOctokit = Awaited<ReturnType<ToolContext["host"]["github"]["getOctokit"]>>;

/**
 * A previous Actions run does not share this process's kv store.
 * The comment on the commit is the durable record.
 */
async function findReviewUrl(
  octokit: ReviewOctokit,
  ref: { owner: string; repo: string; number: number },
  headSha: string,
): Promise<string | null | undefined> {
  const want = headSha.toLowerCase();
  for (let page = 1; page <= 20; page += 1) {
    const response = await octokit.rest.pulls.listReviews({
      owner: ref.owner,
      repo: ref.repo,
      pull_number: ref.number,
      per_page: 100,
      page,
    });
    for (const review of response.data) {
      if (review.commit_id?.toLowerCase() !== want) {
        continue;
      }
      if (!review.body?.includes(REVIEW_MARKER)) {
        continue;
      }
      return review.html_url ?? null;
    }
    if (response.data.length < 100) {
      return undefined;
    }
  }
  return undefined;
}

function flatten(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function reviewBody(input: {
  pros: string[];
  cons: string[];
  mergeScore: number;
  recommendation: Recommendation;
  rationale: string;
}): string {
  const label =
    input.recommendation === "merge"
      ? "Merge"
      : input.recommendation === "needs_work"
        ? "Needs work"
        : "Reject";

  const lines = [
    REVIEW_MARKER,
    "## Code review",
    "",
    "### Pros",
    ...input.pros.map((item) => `- ${flatten(item)}`),
    "",
    "### Cons",
    ...(input.cons.length > 0
      ? input.cons.map((item) => `- ${flatten(item)}`)
      : ["- None noted."]),
    "",
    "### Merge score",
    `**${input.mergeScore}/10** — **${label}.** ${flatten(input.rationale)}`,
  ];
  return lines.join("\n");
}
