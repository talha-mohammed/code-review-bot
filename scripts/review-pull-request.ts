import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  GITHUB_ACTIONS_RUNTIME,
  GITHUB_ACTIONS_RUNTIME_ENV,
} from "../bot/lib/actions-runtime.js";
import { REVIEW_MARKER } from "../bot/lib/review-marker.js";

const exec = promisify(execFile);

const root = fileURLToPath(new URL("..", import.meta.url));
const agentSdk = join(root, "node_modules", ".bin", "agent-sdk");
const port = 3917;
const host = "127.0.0.1";
// `--mode single` serves the channel at this path. `github replay --url`
// posts to that exact URL.
const channelUrl = `http://${host}:${port}/v1/channels/github`;

const TURN_TIMEOUT_MS = 12 * 60 * 1000;
const HEALTH_TIMEOUT_MS = 60_000;

interface PullRef {
  owner: string;
  repo: string;
  number: string;
}

interface ReviewComment {
  commit_id?: string | null;
  body?: string | null;
  html_url?: string | null;
}

interface ReplayReport {
  events?: Array<{
    deliveries?: Array<{ status?: number; ok?: boolean; error?: string }>;
  }>;
}

async function main(): Promise<void> {
  if (process.env.PR_DRAFT === "true") {
    console.log("Skipping draft pull request.");
    return;
  }

  const prUrl = required("PR_URL");
  const action = required("PR_ACTION");
  const headSha = required("PR_HEAD_SHA");
  required("CURSOR_API_KEY");
  required("GITHUB_TOKEN");
  const pr = parsePullRequest(prUrl);

  const existing = await reviewUrl(pr, headSha);
  if (existing !== undefined) {
    console.log(`Review already posted: ${existing}`);
    return;
  }

  // A sandbox policy file still requests sandboxing when the agent option is off.
  await rm(join(homedir(), ".cursor", "sandbox.json"), { force: true });

  const stateRoot = await mkdtemp(join(tmpdir(), "code-review-bot-"));
  const serveEnv: NodeJS.ProcessEnv = {
    ...process.env,
    [GITHUB_ACTIONS_RUNTIME_ENV]: GITHUB_ACTIONS_RUNTIME,
    GITHUB_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
    GH_TOKEN: process.env.GITHUB_TOKEN,
  };

  const server = startServer(stateRoot, serveEnv);
  try {
    await waitForHealth(server);
    const replay = await run(
      agentSdk,
      [
        "github",
        "replay",
        prUrl,
        "--dir",
        root,
        "--host",
        host,
        "--port",
        String(port),
        "--url",
        channelUrl,
        "--action",
        action,
        "--json",
      ],
      serveEnv,
    );
    if (replay.stderr.trim() !== "") {
      console.error(replay.stderr.trim());
    }
    if (replay.code !== 0) {
      throw new Error(replay.stdout || "github replay failed");
    }

    const report = JSON.parse(replay.stdout) as ReplayReport;
    const deliveries = (report.events ?? []).flatMap((event) => event.deliveries ?? []);
    if (deliveries.length === 0) {
      throw new Error("github replay did not reach the review channel");
    }
    const rejected = deliveries.filter((delivery) => delivery.ok !== true);
    if (rejected.length > 0) {
      throw new Error(`github replay was rejected: ${JSON.stringify(rejected)}`);
    }
    const dispatched = deliveries.some((delivery) => delivery.status === 202);
    if (!dispatched) {
      console.log(
        `No review started for ${pr.owner}/${pr.repo}#${pr.number} (${action}, base ${process.env.PR_BASE ?? "unknown"}).`,
      );
      return;
    }

    const sessionId = await waitForTurn(server);
    try {
      const posted = await waitForReview(pr, headSha);
      console.log(`Posted review: ${posted}`);
    } catch (error) {
      const view = await run(
        agentSdk,
        ["session", "get", sessionId, "--url", `http://${host}:${port}`],
        serveEnv,
      );
      const transcript = view.stdout.trim() || view.stderr.trim();
      if (transcript !== "") {
        console.error(transcript);
      }
      throw error;
    }
  } catch (error) {
    const serverLog = server.log().trim();
    if (serverLog !== "") {
      console.error(serverLog);
    }
    throw error;
  } finally {
    await server.stop();
    await rm(stateRoot, { recursive: true, force: true });
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") {
    const hint =
      name === "PR_URL"
        ? "This action only runs on a pull_request event."
        : name === "CURSOR_API_KEY"
          ? "Missing CURSOR_API_KEY. Add it as a repository secret and pass it to the action."
          : `Missing ${name}.`;
    throw new Error(hint);
  }
  return value;
}

function parsePullRequest(url: string): PullRef {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (match === null) {
    throw new Error(`Unsupported pull request URL: ${url}`);
  }
  return { owner: match[1], repo: match[2], number: match[3] };
}

async function reviewUrl(pr: PullRef, headSha: string): Promise<string | undefined> {
  const result = await run(
    "gh",
    ["api", "--paginate", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`],
    process.env,
  );
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout || "Could not list pull request reviews");
  }
  const parsed: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(parsed)) {
    throw new Error("Unexpected reviews payload");
  }
  const want = headSha.toLowerCase();
  for (const review of parsed as ReviewComment[]) {
    if (review.commit_id?.toLowerCase() !== want) {
      continue;
    }
    if (typeof review.body !== "string" || !review.body.includes(REVIEW_MARKER)) {
      continue;
    }
    if (typeof review.html_url === "string" && review.html_url.length > 0) {
      return review.html_url;
    }
  }
  return undefined;
}

async function waitForReview(pr: PullRef, headSha: string): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const url = await reviewUrl(pr, headSha);
    if (url !== undefined) {
      return url;
    }
    await delay(2_000);
  }
  throw new Error(
    `The review turn finished without a comment on ${headSha}.`,
  );
}

function startServer(stateRoot: string, env: NodeJS.ProcessEnv): {
  log: () => string;
  exited: () => boolean;
  stop: () => Promise<void>;
} {
  let log = "";
  const child = spawn(
    agentSdk,
    [
      "serve",
      "--dir",
      root,
      "--mode",
      "single",
      "--dev",
      "--host",
      host,
      "--port",
      String(port),
      "--no-playground",
      "--no-docs",
      "--no-schedules",
      "--state-root",
      stateRoot,
    ],
    {
      cwd: root,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const append = (chunk: Buffer) => {
    log = (log + chunk.toString("utf8")).slice(-100_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return {
    log: () => log,
    exited: () => child.exitCode !== null || child.signalCode !== null,
    stop: () => stopChild(child),
  };
}

async function waitForHealth(server: { exited: () => boolean; log: () => string }): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (server.exited()) {
      throw new Error("agent-sdk serve exited before it was ready");
    }
    try {
      const response = await fetch(`http://${host}:${port}/v1/health`);
      if (response.ok) {
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(500);
  }
  throw new Error(`Timed out waiting for the review server (${lastError})`);
}

async function waitForTurn(server: { exited: () => boolean; log: () => string }): Promise<string> {
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (server.exited()) {
      throw new Error("The review server exited before the turn finished.");
    }
    if (server.log().includes("background dispatch failed")) {
      throw new Error("The review server failed while preparing the pull request.");
    }
    const response = await fetch(`http://${host}:${port}/v1/sessions?latest=1`);
    if (response.ok) {
      const body = (await response.json()) as {
        sessions?: Array<{ sessionId?: string; running?: boolean; turnCount?: number }>;
      };
      const session = body.sessions?.[0];
      if (
        typeof session?.sessionId === "string" &&
        session.running === false &&
        (session.turnCount ?? 0) > 0
      ) {
        return session.sessionId;
      }
    }
    await delay(2_000);
  }
  throw new Error("Timed out waiting for the review turn.");
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  await Promise.race([
    exited,
    delay(5_000).then(() => {
      if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }),
  ]);
}

async function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await exec(file, args, {
      cwd: root,
      env,
      maxBuffer: 20 * 1024 * 1024,
    });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    if (isExecFailure(error)) {
      return {
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
        code: typeof error.code === "number" ? error.code : 1,
      };
    }
    throw error;
  }
}

function isExecFailure(error: unknown): error is {
  stdout?: string;
  stderr?: string;
  code?: number | string;
} {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }
  const code = error.code;
  return code !== "ENOENT" && ("stdout" in error || "stderr" in error);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
