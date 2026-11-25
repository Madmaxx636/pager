/**
 * Whether a failed request only means "the server could not be reached just now" (no signal, Wi-Fi changing, the home router restarting, DNS failing for a minute), as opposed to something being
 * wrong. Those are noted in the activity trail and not filed as problems (a router that restarts every morning filled a problem list with them and hid the one real error); only an outage that
 * goes on for 15 minutes is a problem. A browser reports a lost connection as a TypeError ("Failed to fetch" in Chrome and Electron, "NetworkError when attempting to fetch resource." in
 * Firefox, "Load failed" in Safari) or, for a request that timed out, an AbortError or TimeoutError.
 */
export function isNoConnection(e: unknown): boolean {
  if (e && typeof e === "object" && typeof (e as { status?: unknown }).status === "number") return false;     // the server answered: that is not a lost connection
  const name = String((e as { name?: unknown } | null)?.name ?? ""), message = String((e as { message?: unknown } | null)?.message ?? e);
  if (name === "AbortError" || name === "TimeoutError") return true;
  return e instanceof TypeError && /failed to fetch|networkerror|load failed|network request failed|fetch failed|err_/i.test(message);
}

/** How long the server may be out of reach before that is filed as a problem. */
export const OFFLINE_PROBLEM_MS = 15 * 60_000;
