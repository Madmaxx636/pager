import { AttentionOverlay } from "./ui/AttentionOverlay";
import type React from "react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Mascot } from "./ui/Mascot";
import { applyAppIcon } from "./core/appicon";
import { startAutoSave } from "./core/autosave";
import { applyTheme, getSettings, setSystemTheme, useSettings, type SystemTheme } from "./core/settings";
import { forward, getState, requestNotifications, restoreSession, roomFor, setOpenRoom, useStore } from "./core/store";
import { KeySetup } from "./ui/KeySetup";
const Tour = lazy(() => import("./ui/Tour").then((m) => ({ default: m.Tour })));
import { Auth } from "./ui/Auth";
import { Sidebar } from "./ui/Sidebar";
import { Chat } from "./ui/Chat";
const Settings = lazy(() => import("./ui/Settings").then((m) => ({ default: m.Settings })));
const NewChat = lazy(() => import("./ui/NewChat").then((m) => ({ default: m.NewChat })));
const Search = lazy(() => import("./ui/Search").then((m) => ({ default: m.Search })));
const ChatPicker = lazy(() => import("./ui/ChatPicker").then((m) => ({ default: m.ChatPicker })));
import { AccountsModal, ImportWatcher } from "./ui/Accounts";   // (the rest of the app uses this file too, so it cannot be a separate download)
import { useInfoPanelOpen } from "./core/layout";
const Palette = lazy(() => import("./ui/Palette").then((m) => ({ default: m.Palette })));
import { SHORTCUTS } from "./core/settings";
import { comboOf } from "./core/combo";
import { markUnread, pin, setMuted, setTag, snooze, useInbox } from "./core/store";
import { WhenModal } from "./ui/common";

export function App() {
  const [booting, setBooting] = useState(true);
  const session = useStore((s) => s.session);
  const synced = useStore((s) => s.synced);
  const st = useSettings();
  // Routes: home | chat:<id> | settings[/<page>] | new | search[:<room>] | forward:<room>|<event>
  const [route, setRoute] = useState("home");
  const [accounts, setAccounts] = useState(false);
  const infoOpen = useInfoPanelOpen();
  const [palette, setPalette] = useState(false);
  const [snoozing, setSnoozing] = useState<string>();
  const inbox = useInbox();
  const routeRef = useRef(route); routeRef.current = route;
  const inboxRef = useRef(inbox); inboxRef.current = inbox;
  const nav = useCallback((to: string) => setRoute(to), []);

  useEffect(() => { restoreSession().catch(() => {}).finally(() => setBooting(false)); }, []);
  useEffect(() => startAutoSave(), []);
  useEffect(() => { void applyAppIcon(st.appIcon); }, [st.appIcon]);
  useEffect(() => {
    applyTheme(st);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const f = () => applyTheme(st);
    mq.addEventListener("change", f);
    window.addEventListener("resize", f);
    return () => { mq.removeEventListener("change", f); window.removeEventListener("resize", f); };
  }, [st]);
  useEffect(() => {
    const d = window.pagerDesktop;
    if (!d?.getSystemTheme) return;
    const apply = (t: SystemTheme) => { setSystemTheme(t); applyTheme(getSettings()); };
    void d.getSystemTheme().then(apply).catch(() => {});
    d.onSystemTheme(apply);
  }, []);
  useEffect(() => {
    const open = (e: Event) => nav(`chat:${(e as CustomEvent<string>).detail}`);
    const go = (e: Event) => nav((e as CustomEvent<string>).detail);
    window.addEventListener("pager:nav", go);
    window.addEventListener("pager:open", open);
    window.pagerDesktop?.onOpenRoom((id) => nav(`chat:${id}`));
    return () => { window.removeEventListener("pager:open", open); window.removeEventListener("pager:nav", go); };
  }, [nav]);
  useEffect(() => { if (session) requestNotifications(); }, [session]);

  // Keyboard shortcuts (rebindable in Settings → Keyboard shortcuts).
  useEffect(() => {
    if (!session) return;
    const bound = (id: string) => st.shortcuts[id] ?? SHORTCUTS.find((s) => s.id === id)!.keys;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Shift" || e.key === "Alt" || e.key === "Meta") return;
      const combo = comboOf(e);
      const hit = SHORTCUTS.find((s) => bound(s.id) === combo);
      if (!hit) return;
      const typing = (e.target as HTMLElement)?.matches?.("input, textarea, [contenteditable]");
      if (typing && !combo.includes("Ctrl") && !combo.includes("Alt")) return;
      const cur = routeRef.current.startsWith("chat:") ? routeRef.current.slice(5) : undefined;
      const list = inboxRef.current.filter((c) => !c.archived && !c.lowPriority);
      const move = (d: number, unreadOnly = false) => { const pool = unreadOnly ? list.filter((c) => c.unread > 0 || c.markedUnread || c.id === cur) : list; const i = pool.findIndex((c) => c.id === cur); const n = pool[(i + d + pool.length) % pool.length]; if (n) nav(`chat:${n.id}`); };
      const c = inboxRef.current.find((x) => x.id === cur);
      e.preventDefault();
      switch (hit.id) {
        case "palette": setPalette(true); break;
        case "newChat": nav("new"); break;
        case "search": nav("search"); break;
        case "inChatSearch": if (cur) nav(`search:${cur}`); break;
        case "settings": nav("settings"); break;
        case "prevChat": move(-1); break;
        case "nextChat": move(1); break;
        case "nextUnread": move(1, true); break;
        case "archive": if (c) setTag(c.id, "u.archived", !c.archived); break;
        case "markUnread": if (c) markUnread(c.id, true); break;
        case "mute": if (c) setMuted(c.id, !c.muted); break;
        case "pin": if (c) pin(c.id, !c.pinned); break;
        case "snooze": if (c) setSnoozing(c.id); break;
        case "help": nav("settings/shortcuts"); break;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [session, st.shortcuts, nav]);

  if (booting) return <div className="splash"><Mascot size={140} mood="ring" /></div>;
  if (!session) return <Auth />;

  const [kind, ...rest] = route.split(":");
  const arg = rest.join(":");
  const roomId = kind === "chat" ? arg : null;
  const home = () => nav("home");
  setOpenRoom(roomId);

  let main: React.ReactElement;
  if (kind === "chat") main = <Chat key={arg} roomId={arg} onBack={home} nav={nav} onForward={(m) => nav(`forward:${arg}|${m.id}`)} />;
  else if (route.startsWith("settings")) main = <Settings page={route.split("/")[1] ?? ""} nav={nav} onBack={home} />;
  else if (kind === "new") main = <NewChat onBack={home} onOpen={(id) => nav(`chat:${id}`)} />;
  else if (kind === "search") main = <Search roomId={arg || undefined} onBack={() => nav(arg ? `chat:${arg}` : "home")} onOpen={(id) => nav(`chat:${id}`)} />;
  else if (kind === "forward") {
    const [from, id] = arg.split("|");
    main = <ChatPicker title="Forward to…" onBack={() => nav(`chat:${from}`)} onPick={(target) => { const m = getState().chats[roomFor(from, id)]?.messages.find((x) => x.id === id); if (m) forward(m, target); nav(`chat:${target}`); }} />;
  } else main = <div className="blank"><Mascot size={170} mood={synced ? "idle" : "ring"} /><p>{synced ? "Pick a page to start." : "Syncing…"}</p></div>;

  return (
    <Suspense fallback={null}>
    <div className={"shell" + (route !== "home" ? " pane-open" : "") + (infoOpen ? " info-open" : "")} style={{ ["--sidebar-w" as string]: `${st.sidebarWidth}px` }}>
      <Sidebar selected={roomId} onSelect={(id) => nav(`chat:${id}`)} nav={nav} onAccounts={() => setAccounts(true)} />
      <main className="main">{main}</main>
      <KeySetup />
      <Tour nav={nav} />
      <AttentionOverlay open={(id) => nav(`chat:${id}`)} />
      <ImportWatcher />
      {accounts && <AccountsModal onClose={() => setAccounts(false)} />}
      {palette && <Palette nav={nav} current={roomId ?? undefined} onClose={() => setPalette(false)} onSnooze={setSnoozing} />}
      {snoozing && <WhenModal title="Snooze until" onPick={(at) => { snooze(snoozing, at); setSnoozing(undefined); }} onClose={() => setSnoozing(undefined)} />}
    </div>
    </Suspense>
  );
}
