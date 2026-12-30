// A minimal agent that reports a heartbeat and asks before a risky step.
// Run: HEARTBELL_TOKEN=... AI_GATEWAY_API_KEY=... npx tsx agent.ts
import { generateText, isStepCount } from "ai";
import { heartbellTools } from "./heartbell-tools.ts";

const tools = heartbellTools({
  token: process.env.HEARTBELL_TOKEN,
  onToken: () => console.error("Heartbell created an anonymous account. Get a token you keep with POST /v1/agent/identity and set HEARTBELL_TOKEN."),
});

const { text } = await generateText({
  model: process.env.MODEL ?? "anthropic/claude-sonnet-5.5",
  tools,
  stopWhen: isStepCount(8),
  system:
    "You run the nightly cleanup. Ask the human before deleting anything. " +
    "When done, report a heartbeat for the check nightly-cleanup (every P1D).",
  prompt: "There are 120 stale preview deployments older than 30 days. Clean them up.",
});

console.log(text);
