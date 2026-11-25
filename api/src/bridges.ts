import type { BridgeConfig, Config } from "./config.ts";
import { HttpError } from "./synapse.ts";

/** Calls a mautrix (bridgev2) provisioning API on behalf of a Matrix user. */
export async function bridgeRequest(
  cfg: Config,
  bridge: BridgeConfig,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
  query?: URLSearchParams,
  timeoutMs?: number,
) {
  const url = new URL(`${bridge.url}/_matrix/provision/v3${path}`);
  // Only forward the query params the bridge understands.
  const login = query?.get("login_id");
  if (login) url.searchParams.set("login_id", login);
  url.searchParams.set("user_id", userId);
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${cfg.provisioningSecret}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  }).catch((e: { cause?: { code?: string } }) => {
    const code = e?.cause?.code;
    throw new HttpError(502, `${bridge.name} bridge is unreachable`, { dns: code === "EAI_AGAIN" || code === "ENOTFOUND" });
  });
  const text = await res.text();
  // A bridge that is starting up or going down can answer with a plain page instead of JSON: say so, instead of an "Internal error".
  let data: any;
  try { data = text ? JSON.parse(text) : {}; } catch { throw new HttpError(502, `${bridge.name} bridge sent an answer that could not be read`); }
  if (!res.ok) throw new HttpError(res.status, data.error ?? `${bridge.name} bridge error`, data);
  return data;
}
