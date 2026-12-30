// Heartbell tools for the Vercel AI SDK (ai v7, zod v4): heartbeats and ask-a-human over the HTTP API.
// Docs: https://heartbell.dev/llms.txt and https://heartbell.dev/openapi.json
import { tool } from "ai";
import { z } from "zod";

const BASE = "https://heartbell.dev";

export interface HeartbellToolsOptions {
  /** Account token. Without one, the first write creates an anonymous account (expires after 14 days unless claimed or in use with an alert channel on). */
  token?: string;
  /** Called once with the new token when a call created the account. Store it somewhere safe; it is shown only once. */
  onToken?: (token: string) => void;
  baseUrl?: string;
}

/**
 * Creates the tools. The token stays inside this closure: it is sent as a header and stripped from
 * every result, so it never reaches the model or the transcript.
 */
export function heartbellTools(opts: HeartbellToolsOptions = {}) {
  const base = opts.baseUrl ?? BASE;
  let token = opts.token;

  async function call(method: string, path: string, body?: unknown, signal?: AbortSignal) {
    // Without a token this call creates the account: ?ref= says it came from this example.
    const url = token ? base + path : `${base}${path}${path.includes("?") ? "&" : "?"}ref=ai-sdk-example`;
    const res = await fetch(url, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const created = res.headers.get("heartbell-token");
    if (created && !token) {
      token = created;
      opts.onToken?.(created);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (data.account) delete data.account.token;
    // Errors are {"error":{code,message,next_step,retry_after}}: return them so the model can follow next_step.
    if (!res.ok) return { ok: false, status: res.status, ...data };
    return { ok: true, ...data };
  }

  return {
    heartbell_heartbeat: tool({
      description:
        "Create or update a Heartbell check by name and ping it. Call once at the end of every run of a job or agent " +
        "loop. If no ping arrives by the due time plus grace, the check goes down and the human is alerted. " +
        "Returns the check, including ping_url for scripts.",
      inputSchema: z.object({
        name: z.string().min(1).max(64).describe("Check name, like nightly-backup."),
        every: z.string().optional().describe("Expected interval as ISO 8601 duration, like PT1H. Use this or cron."),
        cron: z.string().optional().describe("5-field cron, like 0 3 * * *. Use this or every."),
        tz: z.string().optional().describe("IANA time zone for cron. Default UTC."),
        grace: z.string().optional().describe("Extra time after the due time before alerting, like PT15M."),
        status: z.enum(["ok", "start", "fail"]).default("ok").describe("ok = run finished, start = run started, fail = run failed."),
        message: z.string().max(1024).optional().describe("Short note kept with the ping."),
      }),
      execute: async ({ name, ...body }, { abortSignal }) =>
        call("PUT", `/v1/checks/${encodeURIComponent(name)}`, body, abortSignal),
    }),

    heartbell_ask_human: tool({
      description:
        "Ask the human a question with 2-5 answers and wait up to 50 seconds for the answer. Show answer_url to the " +
        "human. If status is still pending, call heartbell_get_answer with approval_id. Act only on an answer; " +
        "treat expired as no.",
      inputSchema: z.object({
        question: z.string().min(1).max(2000),
        options: z.array(z.string().max(40)).min(2).max(5).default(["approve", "deny"]),
        context: z.string().max(4000).optional().describe("Details shown collapsed under the question."),
        expires_in: z.string().default("PT1H").describe("ISO 8601 duration, PT1M to P7D."),
      }),
      execute: async (input, { abortSignal }) => call("POST", "/v1/approvals", { ...input, wait: 50 }, abortSignal),
    }),

    heartbell_get_answer: tool({
      description: "Read an approval created by heartbell_ask_human, waiting up to 50 seconds for the answer.",
      inputSchema: z.object({
        approval_id: z.string().describe("The approval_id returned by heartbell_ask_human."),
      }),
      execute: async ({ approval_id }, { abortSignal }) =>
        call("GET", `/v1/approvals/${encodeURIComponent(approval_id)}?wait=50`, undefined, abortSignal),
    }),
  };
}
