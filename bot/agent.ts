import { defineAgent } from "@grok/agent-sdk";
import { usesGitHubActionsToken } from "./lib/actions-runtime.js";

export default defineAgent({
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  tools: ["read"],
  local: {
    // GitHub-hosted runners cannot start the local sandbox.
    sandbox: !usesGitHubActionsToken(),
  },
});
