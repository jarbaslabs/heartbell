export interface PingOptions {
  /** Report that a run started. It must end with a success ping within the check's grace time. */
  start?: boolean;
  /** Report a failed run: alerts now. */
  fail?: boolean;
  /** Log a message without changing the check's state. */
  log?: boolean;
  /** Report a process exit status: 0 is success, 1-255 is a failure. */
  status?: number;
  /** Message kept with the ping. Only the last 1024 characters are sent. */
  body?: string;
  /** Per-attempt timeout in milliseconds. Default 10000. */
  timeout?: number;
  /** Retries after a network error, timeout, 429 or 5xx. Default 3. */
  retries?: number;
  /** First retry delay in milliseconds, doubled each time. Default 500. */
  retryDelay?: number;
  /** A fetch implementation, for runtimes or tests without a global one. */
  fetch?: typeof globalThis.fetch;
}

export interface WrapOptions extends Omit<PingOptions, "start" | "fail" | "log" | "status" | "body"> {
  /** Send /start before running. Default true. */
  start?: boolean;
}

/**
 * Pings a check's ping_url (https://heartbell.dev/p/<uuid>). Resolves to true when accepted and false
 * when it could not be delivered; never rejects for delivery problems.
 */
export function ping(url: string, opts?: PingOptions): Promise<boolean>;

/**
 * Sends /start, runs fn, then a success ping, or /fail with the error message (and rethrows) if fn throws.
 */
export function wrap<T>(url: string, fn: () => T | Promise<T>, opts?: WrapOptions): Promise<T>;

export function suffixFor(opts?: PingOptions): string;
export function normalizeUrl(url: string): string;
export function tail(text: unknown, max?: number): string;

declare const _default: { ping: typeof ping; wrap: typeof wrap };
export default _default;
