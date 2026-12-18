import { defineEval, includes } from "@grok/agent-sdk/evals";

const OPENED = [
  "GitHub pull request trigger: acme/api#12",
  "Action: opened",
  "PR: https://github.com/acme/api/pull/12",
  "Title: Add health endpoint",
  "Head: feat/health (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)",
  "Base: main",
  "Author: sam",
  "",
  "Review https://github.com/acme/api/pull/12.",
  "Read pr/diff.patch once, then call post_review with pros, cons, mergeScore, and recommendation.",
].join("\n");

export default defineEval({
  tags: ["smoke"],
  description: "Calls post_review with a merge score after reading the diff.",
  async test(t) {
    await t.send(OPENED, {
      workspaceFiles: {
        "pr/diff.patch": [
          "diff --git a/src/health.ts b/src/health.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/health.ts",
          "@@ -0,0 +1,3 @@",
          "+export function health() {",
          '+  return { ok: true };',
          "+}",
        ].join("\n"),
        "pr/head.sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "pr/meta.json": JSON.stringify({
          title: "Add health endpoint",
          baseRef: "main",
          headRef: "feat/health",
          author: "sam",
          additions: 3,
          deletions: 0,
          changedFiles: 1,
        }),
      },
    });
    t.succeeded();
    t.calledTool("post_review");
    t.check(t.reply, includes(/[0-9]|merge|needs.?work|reject|score/i));
  },
});
