/**
 * The saved copy of your chats (what the app shows at once when it starts, before the server has answered) is one record per chat plus a small index. A save writes only the chats
 * that were replaced since the last one, not all of them: with a few hundred chats the old way, one record holding everything, stopped the page for 75 to 500 ms after every burst of
 * messages.
 */
import { STATUS_SENT, type ChatState } from "./types";

export const CACHE_META = "cache2:meta";
export const CACHE_CHAT = "cache2:chat:";

/** The form a chat is saved in: only what the server has (not messages still being sent) and nobody typing; an over-long chat is cut to its newest messages. */
export function savedForm(c: ChatState, keep: number, cut: (c: ChatState, keep: number) => ChatState): ChatState {
  const sent = c.messages.filter((m) => m.status === STATUS_SENT);
  return sent.length <= keep ? { ...c, messages: sent, typing: [] } : { ...cut({ ...c, messages: sent }, keep), typing: [] };
}

export interface CachePlan {
  /** Chats to write: the id and the form to save. */
  changed: [string, ChatState][];
  /** Chats that are no longer there (left, or the account was reset): their records go. */
  removed: string[];
  /** The ids of all chats after this save, for the index. */
  ids: string[];
}

/**
 * Compares the chats now with what was last written ([saved] holds, for each id, the very object that was written; a chat nobody has replaced since is the same object, so it
 * needs no writing). [stored] are the ids that have a record.
 */
export function planCacheWrite(now: Record<string, ChatState>, saved: ReadonlyMap<string, ChatState>, stored: ReadonlySet<string>, keep: number, cut: (c: ChatState, keep: number) => ChatState): CachePlan {
  const changed: [string, ChatState][] = [];
  for (const [id, c] of Object.entries(now)) if (saved.get(id) !== c || !stored.has(id)) changed.push([id, savedForm(c, keep, cut)]);
  const removed = [...stored].filter((id) => !(id in now));
  return { changed, removed, ids: Object.keys(now) };
}
