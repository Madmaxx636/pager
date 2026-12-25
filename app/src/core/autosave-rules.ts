/** Which messages' files go into the folder, and what they are called (the same rules as the phone's AutoSave.kt). */
import type { Msg } from "./types";

export const wantsSaving = (m: Msg, me: string, since: number, done: Set<string>): boolean =>
  (m.type === "m.image" || m.type === "m.video") && !m.sticker && !!m.mxc && m.id.startsWith("$") && m.sender !== me && m.ts >= since && !done.has(m.id);

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/3gpp": "3gp" };
/** The only kinds of file auto-download writes: the sender chooses the type and the name, and must not be able to put a program in your folder. */
const MEDIA_EXT = /^(jpe?g|png|gif|webp|heic|heif|avif|bmp|mp4|m4v|webm|mov|3gp|mkv|avi)$/;
export function saveName(m: Pick<Msg, "id" | "ts" | "type" | "mime" | "body">, chat: string): string {
  const d = new Date(m.ts), p = (n: number) => String(n).padStart(2, "0");
  const when = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  const found = EXT[m.mime ?? ""] ?? /\.([a-z0-9]{2,5})$/i.exec(m.body)?.[1]?.toLowerCase() ?? "";
  const ext = MEDIA_EXT.test(found) ? found : m.type === "m.video" ? "mp4" : "jpg";
  const who = chat.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 40) || "chat";
  return `${when}_${who}_${m.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 6)}.${ext}`;
}

/** Files already saved (id, when it was sent), newest [cap] kept. What falls off moves the starting point up, so it is never saved a second time. */
export function rememberSaved(saved: { since: number; done: [string, number][] }, id: string, ts: number, cap = 5000): { since: number; done: [string, number][] } {
  const all: [string, number][] = [...saved.done, [id, ts]];
  if (all.length <= cap) return { since: saved.since, done: all };
  all.sort((a, b) => a[1] - b[1]);
  const dropped = all.splice(0, all.length - cap);
  return { since: Math.max(saved.since, dropped[dropped.length - 1][1] + 1), done: all };
}
