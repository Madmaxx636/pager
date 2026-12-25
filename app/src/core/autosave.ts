/**
 * "Save photos and videos to a folder" (desktop app): every picture and video others send, from the moment it is switched on, is written into the folder you
 * picked. The desktop shell keeps the folder and does the writing; this decides what, and remembers what is done (on this computer only).
 */
import { getState, mediaBytes, subscribe } from "./store";
import { getSettings } from "./settings";
import { displayName, type ChatState, type Msg } from "./types";
import { rememberSaved, saveName, wantsSaving } from "./autosave-rules";

const KEY = "pager.autosave";
type Saved = { user: string; since: number; done: [string, number][] };
const read = (): Saved | undefined => { try { return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? undefined; } catch { return undefined; } };
const write = (s: Saved | undefined) => { try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* private mode */ } };

let started = false;
let state: Saved | undefined, done = new Set<string>(), busy = false, again = false, timer: number | undefined;
const scanned = new Map<string, Msg[]>();                 // the message list of each page as last looked through
const failed = new Map<string, number>();
const TRIES = 12;                                        // (one every five minutes: an hour of trying)

export const autoSaveAvailable = () => !!window.pagerDesktop?.autoSave;
export const autoSaveFolder = async (): Promise<string | undefined> => (read() ? (await window.pagerDesktop?.autoSave?.folder()) || undefined : undefined);

/** Asks for the folder and switches it on. Returns the folder, or undefined when the picking was cancelled. */
export async function chooseAutoSaveFolder(): Promise<string | undefined> {
  const dir = await window.pagerDesktop?.autoSave?.pick();
  if (!dir) return undefined;
  const user = getState().session?.userId ?? "";
  if (state?.user !== user) state = { user, since: Date.now(), done: [] };
  done = new Set(state.done.map(([id]) => id)); write(state); scanned.clear(); schedule();
  return dir;
}
export function stopAutoSave() { state = undefined; done = new Set(); scanned.clear(); write(undefined); window.pagerDesktop?.autoSave?.off(); }

function schedule() { if (!state || timer !== undefined) return; timer = window.setTimeout(() => { timer = undefined; void run(); }, 1000); }

async function run() {
  if (busy) { again = true; return; }
  const me = getState().session?.userId;
  if (!state || !me || state.user !== me || getSettings().lowData) return;
  busy = true;
  try {
    const wanted: { chat: ChatState; m: Msg }[] = [];
    for (const chat of Object.values(getState().chats)) {
      if (scanned.get(chat.id) === chat.messages) continue;
      scanned.set(chat.id, chat.messages);
      for (const m of chat.messages) if (wantsSaving(m, me, state.since, done)) wanted.push({ chat, m });
    }
    for (const { chat, m } of wanted) {
      if (!state) break;
      if ((failed.get(m.id) ?? 0) >= TRIES) continue;
      try {
        const blob = await mediaBytes(m.mxc!);
        await window.pagerDesktop!.autoSave!.write(saveName(m, displayName(chat, me)), new Uint8Array(await blob.arrayBuffer()));
        if (!state) break;                        // (switched off while it was being fetched)
        done.add(m.id); Object.assign(state, rememberSaved(state, m.id, m.ts)); write(state);
      } catch (e) {
        failed.set(m.id, (failed.get(m.id) ?? 0) + 1);
        window.pagerDesktop?.log?.(`auto-download: could not save a file: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      }
    }
  } finally { busy = false; if (again) { again = false; schedule(); } }
}

export function startAutoSave() {
  if (started || !autoSaveAvailable()) return;
  started = true;
  state = read(); done = new Set(state?.done.map(([id]) => id));
  subscribe(schedule);
  window.setInterval(() => { scanned.clear(); schedule(); }, 5 * 60_000);             // (another try for whatever could not be fetched or written)
  schedule();
}
