// Heartbell client: ping a check's ping_url (Healthchecks.io-compatible) and wrap work with start/success/fail.
// Zero dependencies; needs a global fetch (Node 18+, Deno, Bun, browsers, workers).

const MAX_BODY = 1024;

/**
 * The suffix for a ping: "" (success), "/start", "/fail", "/log" or "/<exit status>".
 * @param {import("./index.js").PingOptions} [opts]
 */
export function suffixFor(opts = {}) {
  const picked = ["start", "fail", "log"].filter((k) => opts[k]);
  if (opts.status != null) picked.push("status");
  if (picked.length > 1) throw new TypeError(`heartbell: use only one of start, fail, log and status (got ${picked.join(", ")})`);
  if (opts.start) return "/start";
  if (opts.fail) return "/fail";
  if (opts.log) return "/log";
  if (opts.status != null) {
    const s = opts.status;
    if (!Number.isInteger(s) || s < 0 || s > 255) throw new TypeError("heartbell: status must be an integer exit status from 0 to 255");
    return `/${s}`;
  }
  return "";
}

/** Checks and normalizes a ping URL. Throws a TypeError without echoing the URL, which is a secret. */
export function normalizeUrl(url) {
  if (typeof url !== "string" || !url) throw new TypeError("heartbell: ping URL is missing (the check's ping_url, https://heartbell.dev/p/<uuid>)");
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new TypeError("heartbell: ping URL is not a valid URL");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new TypeError("heartbell: ping URL must be http(s)");
  return url.replace(/\/+$/, "");
}

/** Keeps the last `max` characters, the part of a log that usually explains a failure. */
export function tail(text, max = MAX_BODY) {
  if (text == null) return "";
  const s = String(text);
  return s.length > max ? s.slice(s.length - max) : s;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends one ping. Resolves to true when Heartbell accepted it, false when it could not be delivered
 * (network error, timeout, 4xx/5xx after retries). Never rejects for delivery problems, so monitoring
 * cannot break the job; it only throws TypeError for invalid arguments.
 * @param {string} url
 * @param {import("./index.js").PingOptions} [opts]
 * @returns {Promise<boolean>}
 */
export async function ping(url, opts = {}) {
  const target = normalizeUrl(url) + suffixFor(opts);
  const retries = opts.retries ?? 3;
  const timeout = opts.timeout ?? 10_000;
  const body = opts.body == null || opts.body === "" ? undefined : tail(opts.body, MAX_BODY);
  const doFetch = opts.fetch ?? globalThis.fetch;
  for (let attempt = 0; ; attempt++) {
    let retryAfter = 0;
    try {
      const res = await doFetch(target, {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8", "user-agent": "heartbell-js/0.1.0" },
        body,
        signal: AbortSignal.timeout(timeout),
      });
      try { await res.arrayBuffer(); } catch { /* body is just "OK" */ }
      if (res.ok) return true;
      // 4xx other than 429 will not get better by retrying (404 = unknown check, 400 = bad exit status).
      if (res.status !== 429 && res.status < 500) return false;
      retryAfter = Number(res.headers?.get?.("retry-after")) || 0;
    } catch {
      // network error or timeout: retry
    }
    if (attempt >= retries) return false;
    const backoff = opts.retryDelay ?? 500;
    await sleep(Math.min(retryAfter ? retryAfter * 1000 : backoff * 2 ** attempt, 60_000));
  }
}

/**
 * Runs `fn` between a /start ping and a success ping. If `fn` throws, sends /fail with the error message
 * and rethrows. Ping failures never change the outcome of `fn`.
 * @template T
 * @param {string} url
 * @param {() => T | Promise<T>} fn
 * @param {import("./index.js").WrapOptions} [opts]
 * @returns {Promise<T>}
 */
export async function wrap(url, fn, opts = {}) {
  normalizeUrl(url);
  if (typeof fn !== "function") throw new TypeError("heartbell: wrap needs a function");
  const { start = true, ...pingOpts } = opts;
  if (start) await ping(url, { ...pingOpts, start: true });
  let result;
  try {
    result = await fn();
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    await ping(url, { ...pingOpts, fail: true, body: message.slice(0, MAX_BODY) });
    throw err;
  }
  await ping(url, pingOpts);
  return result;
}

export default { ping, wrap };
