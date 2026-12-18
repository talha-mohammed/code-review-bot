# code-review-bot

Generic GitHub PR review agent built with `@grok/agent-sdk`.

On `opened`, `synchronize`, and `ready_for_review` (non-draft PRs whose
**base branch** is allowlisted), it seeds `pr/diff.patch` and posts one
review comment with:

- **Pros**
- **Cons**
- **Merge score** 0–10 and a short recommendation (`merge` / `needs work` / `reject`)

Repos are not hard-coded. Pass them at serve/deploy time, or run the
GitHub Action from the repository you want reviewed.

## Local credentials

Set a Cursor API key (do not paste it into chat):

```bash
export CURSOR_API_KEY=…          # or CURSOR_API_KEY_FILE / agent-sdk login
```

Optional base-branch allowlist (comma-separated). Default: `main,master`.

```bash
export REVIEW_BASE_BRANCHES=main,master,release
```

## Run locally

```bash
cd code-review-bot
npx @grok/agent-sdk@0.8.1 validate --dir .
npx @grok/agent-sdk@0.8.1 serve --dir . --mode single --dev \
  --cursor-events --repo owner/name
```

Playground: `http://127.0.0.1:3000/playground`

Replay a PR you can read (no push required):

```bash
npx @grok/agent-sdk@0.8.1 github replay https://github.com/owner/name/pull/12 --dir .
```

## GitHub Actions

`.github/workflows/code-review.yml` runs this bot on pull requests to
this repository. Add a repository secret named `CURSOR_API_KEY`.
Pull requests opened from forks are skipped, because they do not
receive that secret.

The job posts one review comment. It does not approve or request
changes. A second run on the same commit does not post again.

Another repository can call the action:

```yaml
name: Code review
on:
  pull_request:
    types: [opened, synchronize, ready_for_review]
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    steps:
      - uses: OWNER/code-review-bot@REF
        with:
          cursor-api-key: ${{ secrets.CURSOR_API_KEY }}
          github-token: ${{ github.token }}
```

## Checks

```bash
npx @grok/agent-sdk@0.8.1 validate --dir .
npx @grok/agent-sdk@0.8.1 info --dir . --json
npx @grok/agent-sdk@0.8.1 eval --dir . --list
npx tsc --noEmit -p .
```

Model turns (`run` / `eval`) need a Cursor credential.

## Deploy notes

Hosted deploys watch the repositories you pass at deploy time
(`repositories` / `--cursor-events-repo`), not a list in source.
`cursorAccount: true` + `pr-write` is the channel path; install Cursor’s
GitHub App on each watched repo for your team.

Do not deploy until you confirm the slug, repository URL, ref, agentDir,
and watched repositories.
