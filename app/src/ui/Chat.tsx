import { attended, onAttended } from "../core/presence";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasFiles } from "../core/dragfiles";
import { callOptionsFor, type CallOption } from "../core/callout";
import { ownContacts } from "../core/names";
import type { Gif } from "../core/gifs";
import { setInfoPanelOpen } from "../core/layout";
import {
  AlarmClock, ArrowLeft, Bell, BellOff, Check, ChevronDown, ChevronLeft, Clock, ChevronRight, Copy, Download, FileText, Forward, Info, Link2, LogOut, Mic, Pencil, Pin, Plus,
  CalendarDays, Reply, ExternalLink, Lock, Share2, Search, Send, Smile, Hourglass, Star, Tag, Trash2, X, Code2, Video, Phone,
} from "lucide-react";
import { crumb, recordIncident } from "../core/applog";
import { ChatState, Msg, STATUS_FAILED, STATUS_SENT, displayName, isArchived, isGroup, isLowPriority, isPinned, labelsOf, nameOf, peopleCount, previewOf, readersOf, isBridgeBot, isBotRoom, realPeople } from "../core/types";
import { networkMeta } from "../core/emoji";
import { useSettings, AppSettings, ChatNotifPrefs } from "../core/settings";
import {
  chatNotifPrefs, setChatNotif, siblingsOf, warmUp, edit, enableEncryption, endPoll, forward as _forward, loadOlder, readingOlder, markRead, markUnread, me, members, muteLeft, mediaUrl, pin, react, remind, remove, rename, schedule, send, sendAttention, sendContact, sendFile, gifFile,
  sendLocation, sendPoll, sendSticker, setDraft, setLowPriority, setMuted, setTag, snooze, leave, saveAsSticker, toggleStar, typing, useStore, votePoll, getState, setLinks, loadWholeHistory, setAlias, setSolo,
} from "../core/store";
import { addLink, buildMerged, groupOf, suggestLinks, unlink } from "../core/links";
import { aliasOf, receiptIndex } from "../core/types";
import { groupFaces } from "../core/faces";
import { SOUNDS, playSound } from "../core/sounds";
import { Avatar, GroupAvatar, EmojiPicker, TypingDots, IconButton, Modal, Select, SheetItem, Switch, WhenModal, humanSize, useEscape, useMxc } from "./common";
import { MessageRow } from "./Message";
import { Effects } from "./Effects";
import { AttachKind, AttachMenu, AttentionModal, ContactModal, GifModal, PollModal, SavedRepliesModal, StickerModal } from "./Attach";
import { dayStart } from "../core/format";
import { firstUrl } from "./rich";
import type { Nav } from "./Sidebar";

const dayLabel = (d: Date) => {
  const t = new Date(); const y = new Date(); y.setDate(t.getDate() - 1);
  return d.toDateString() === t.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday" : d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric", year: d.getFullYear() === t.getFullYear() ? undefined : "numeric" });
};

type Item = { kind: "day"; key: string; label: string } | { kind: "unread"; key: string } | { kind: "hole"; key: string } | { kind: "msg"; key: string; msg: Msg; index: number; first: boolean; last: boolean };
function buildItems(messages: Msg[], unreadBefore: string | undefined, gapMs: number, holeAfter?: number): Item[] {
  const out: Item[] = []; let lastDay = "";
  messages.forEach((m, i) => {
    const d = new Date(m.ts), k = d.toDateString();
    // Messages are still being fetched for the stretch between what was saved from before and what has just arrived: say so there, instead of the two parts meeting as if nothing were missing.
    if (holeAfter != null && i > 0 && messages[i - 1].ts <= holeAfter && m.ts > holeAfter) out.push({ kind: "hole", key: "hole" });
    if (k !== lastDay) { out.push({ kind: "day", key: `day-${k}`, label: dayLabel(d) }); lastDay = k; }
    if (m.id === unreadBefore) out.push({ kind: "unread", key: "unread" });
    const prev = messages[i - 1], next = messages[i + 1], before = out[out.length - 1];
    const first = !prev || prev.sender !== m.sender || prev.room !== m.room || m.ts - prev.ts > gapMs || before.kind !== "msg";
    const last = !next || next.sender !== m.sender || next.room !== m.room || next.ts - m.ts > gapMs || new Date(next.ts).toDateString() !== k || next.id === unreadBefore;
    out.push({ kind: "msg", key: m.id, msg: m, index: i, first, last });
  });
  return out;
}

const notifSummary = (p?: ChatNotifPrefs) => !p || ((!p.level || p.level === "default") && (!p.mode || p.mode === "default") && (!p.sound || p.sound === "default") && (!p.preview || p.preview === "default")) ? "Default"
  : [p.level === "priority" ? "Priority" : p.level === "silent" ? "Silent" : "", p.mode && p.mode !== "default" ? { all: "Every message", mentions: "Mentions only", none: "Off" }[p.mode] : "", p.sound === "off" ? "Silent" : "", p.preview === "hide" ? "Hidden previews" : p.preview === "show" ? "Shown previews" : ""].filter(Boolean).join(" · ");
/** "Billy · WhatsApp": who you are writing to and on which service. */
const placeholderName = (chat: ChatState) => `${displayName(chat, me()).split(/\s+/)[0] || "chat"} · ${networkMeta(chat.network).label}`;
const fullTime = (ts: number) => new Date(ts).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

export function Chat({ roomId, onBack, nav, onForward }: { roomId: string; onBack: () => void; nav: Nav; onForward: (m: Msg) => void }) {
  const dsk = true; // one header (name with the network switcher, Encrypted underneath) and one info panel on every screen
  const raw = useStore((s) => s.chats[roomId]);
  const links = useStore((s) => s.links), solo = useStore((s) => s.solo);
  // Only this person's own chats, so a message in some other chat does not redraw this one.
  const allChats = useStore((s) => Object.fromEntries((groupOf(s.links, roomId) ?? [roomId]).filter((id) => s.chats[id]).map((id) => [id, s.chats[id]])));
  // A person on several networks reads as one conversation: every chat in their group, in time order.
  const merged = useMemo(() => (!solo.includes(roomId) ? buildMerged(allChats, links, roomId) : undefined), [solo, roomId, allChats, links]);
  const chat = merged ?? raw;
  const groupIds = merged ? (groupOf(links, roomId) ?? [roomId]).filter((id) => allChats[id]) : [roomId];
  const [via, setVia] = useState<string>();
  const sendRoom = merged ? (via && groupIds.includes(via) ? via : merged.messages[merged.messages.length - 1]?.room ?? roomId) : roomId;
  const stars = useStore((s) => s.stars);
  useStore((s) => s.aliases); // a name you gave this chat
  const st = useSettings();
  const user = me();
  const scroller = useRef<HTMLDivElement>(null);
  const [infoOpen, setInfoOpen] = useState(false); // the info panel stays out of the way until you ask for it
  // Desktop: clicking anywhere outside the info panel closes it again.
  useEffect(() => {
    if (!dsk || !infoOpen) return;
    const away = (e: MouseEvent) => { const t = e.target as HTMLElement; if (!t.closest(".info, .info-toggle, .modal, .menu, .overlay, [role=dialog]")) setInfoOpen(false); };
    document.addEventListener("mousedown", away); return () => document.removeEventListener("mousedown", away);
  }, [dsk, infoOpen]);
  useEffect(() => { setInfoPanelOpen(infoOpen); return () => setInfoPanelOpen(false); }, [infoOpen]);
  const [menu, setMenu] = useState<{ msg: Msg; x: number; y: number }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  useEscape(!!menu, closeMenu);
  const [viewer, setViewer] = useState<string>();
  const [picker, setPicker] = useState<Msg>();
  const [who, setWho] = useState<{ msg: Msg; key: string }>();
  const [details, setDetails] = useState<Msg>();
  const [replyTo, setReplyTo] = useState<Msg>();
  const [editing, setEditing] = useState<Msg>();
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);   // enters minus leaves: a drag over a child fires a leave on the section, which must not hide the hint
  const [confirmDel, setConfirmDel] = useState<Msg>();
  // Jump to a date: older messages are loaded back to that day, then the page scrolls to the first message from it.
  const [pickDate, setPickDate] = useState(false);
  const [dateValue, setDateValue] = useState("");
  const [going, setGoing] = useState<{ ts: number; loaded: boolean }>();
  const [shortOfDate, setShortOfDate] = useState(false);
  const dateAbort = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => { dateAbort.current?.abort(); setGoing(undefined); setPickDate(false); setShortOfDate(false); }, [roomId]);

  const messages = chat?.messages ?? [];
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const images = useMemo(() => messages.filter((m) => m.type === "m.image" && m.mxc && !m.sticker), [messages]);
  // Read = a person read it. Delivered = the bridge says it reached the other network (its bot sends that receipt).
  const readIndex = useMemo(() => {
    const r = chat?.receipts ?? {};
    return Math.max(-1, ...Object.entries(r).filter(([u]) => u !== user && !isBridgeBot(u)).map(([, id]) => receiptIndex(messages, chat?.eventTs, id)));
  }, [chat?.receipts, chat?.eventTs, messages, user]);
  const deliveredIndex = useMemo(() => {
    // Once the bridge reports deliveries in this chat, only those count (its own receipt then just means "sent"); until then its receipt is the best we have.
    const reported = chat?.statusSeen
      ? Math.max(-1, ...Object.keys(chat.deliveredTo ?? {}).map((id) => receiptIndex(messages, chat.eventTs, id)))
      : Math.max(-1, ...Object.entries(chat?.receipts ?? {}).filter(([u]) => isBridgeBot(u)).map(([, id]) => receiptIndex(messages, chat?.eventTs, id)));
    // Some deliveries are never reported (the bridge only sometimes says so): anything you sent before a message the other side wrote has plainly arrived.
    let theirs = -1; for (let i = messages.length - 1; i >= 0; i--) if (messages[i].sender !== user && !isBridgeBot(messages[i].sender)) { theirs = i; break; }
    return Math.max(reported, theirs);
  }, [chat?.receipts, chat?.deliveredTo, chat?.statusSeen, chat?.eventTs, messages, user]);
  // The newest message you sent: the iPhone look says Delivered or Read under it.
  const latestMine = useMemo(() => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i].sender === user && messages[i].status === STATUS_SENT) return messages[i].id; return undefined; }, [messages, user]);
  const group = chat ? isGroup(chat) || new Set(messages.map((m) => m.sender)).size > 2 : false;

  // Where the unread messages begin. Once it is known it stays (new messages arriving must not move the line). It is only known when the first unread message is really loaded:
  // with more unread than loaded the line used to be put before the oldest loaded message, and the page opened there, a long way from where the unread messages start.
  const unreadFixed = useRef<{ room: string; id: string } | null>(null);
  // How things stood when the chat opened: opening it marks it read at once, so the count and the read marker are gone by the time older messages have loaded.
  const openSnap = useRef<{ room: string; unread: number; read?: string } | null>(null);
  if (chat && openSnap.current?.room !== roomId) openSnap.current = { room: roomId, unread: chat.unread, read: chat.receipts[user] };
  const unreadBefore = useMemo(() => {
    const snap = openSnap.current;
    if (!chat || !snap) return undefined;
    if (unreadFixed.current?.room === roomId) return unreadFixed.current.id;
    const i = snap.read ? chat.messages.findIndex((m) => m.id === snap.read) : -1;
    const fresh = i >= 0 ? chat.messages.slice(i + 1) : snap.unread > 0 && snap.unread <= chat.messages.length ? chat.messages.slice(-snap.unread) : [];
    const id = fresh.find((m) => m.sender !== user)?.id;
    if (id) unreadFixed.current = { room: roomId, id };
    return id;
  }, [roomId, chat != null, chat?.messages.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // More unread than we have loaded: read further back (a few hundred at most) so the line can be drawn where it belongs.
  const unreadUnknown = !!chat && !!openSnap.current && !unreadFixed.current?.id && openSnap.current.unread > chat.messages.length && openSnap.current.unread <= 600;
  const wantMore = useRef(false); wantMore.current = unreadUnknown;
  useEffect(() => { if (unreadUnknown) groupIds.forEach((id) => loadOlder(id, 0, () => wantMore.current)); }, [unreadUnknown, messages.length, groupIds.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => buildItems(messages, unreadBefore, st.groupGapMin * 60_000, chat?.gap?.oldTs), [messages, unreadBefore, st.groupGapMin, chat?.gap?.oldTs]);

  // Scroll: open at the unread divider (or bottom), stick to bottom for new messages, keep position when older ones load.
  const opened = useRef<string>("");
  const stick = useRef(true);
  // Where we last scrolled to ourselves: a scroll event that lands there was not you moving, so it must not turn "stay at the newest" off
  // (a picture loading between our scroll and its event used to make the page stop following new messages).
  const ours = useRef(-1);
  const toBottom = useCallback(() => {
    const el = scroller.current; if (!el) return;
    el.scrollTop = el.scrollHeight; ours.current = el.scrollTop;
  }, []);
  // Late layout (pictures, fonts, a window that was not drawing) can change the height after the first scroll: look again a few times.
  const settle = useCallback(() => {
    toBottom();
    for (const ms of [60, 250, 800]) window.setTimeout(() => { if (stick.current) toBottom(); }, ms);
    requestAnimationFrame(() => { if (stick.current) toBottom(); });
  }, [toBottom]);
  // What you are reading: the first message at the top of the list and how far down it sits. Whatever changes above it (older messages arriving, a hole being filled, a picture
  // finishing loading) moves it; it is put back where it was, so the words under your eyes stay still. (The browser's own version of this is off for the list: it does not work
  // at the very top, which is where older messages are asked for.)
  const prevLast = useRef<string | undefined>(undefined);
  const anchor = useRef<{ id: string; y: number } | null>(null);
  const topMsg = (el: HTMLElement) => {
    // the first message that reaches into the visible part, found by halving the list (it can hold thousands of messages)
    const kids = el.children, top = el.getBoundingClientRect().top; let lo = 0, hi = kids.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if ((kids[mid] as HTMLElement).getBoundingClientRect().bottom > top + 1) hi = mid; else lo = mid + 1; }
    for (let i = lo; i < Math.min(kids.length, lo + 6); i++) { const k = kids[i] as HTMLElement; if (k.dataset.id) return { id: k.dataset.id, y: k.getBoundingClientRect().top - top }; }
    return null;
  };
  // The jump recorder: when the list moves by itself, or gets shorter under you while you are at the bottom, a line goes to Settings > Advanced > Logs saying by how much and what the
  // page had just changed (kinds of elements only, never message text, names or keys), so a jump that happens on a real computer can be looked at afterwards.
  const lastMax = useRef(0);                       // how far the list could be scrolled when it was last looked at
  const recent = useRef({ at: 0, what: "" });      // what the page changed just now
  const jumpLog = useRef({ at: 0, n: 0 });
  const lastNote = useRef({ at: 0, px: 0 });
  const noteJump = useCallback((what: string, px: number, size?: { v: number; c: number }) => {
    const now = Date.now(), j = jumpLog.current; if (now - j.at > 10_000) { j.at = now; j.n = 0; }
    if (now - lastNote.current.at < 400 && Math.abs(lastNote.current.px - px) < 3) return;        // the same one, seen by a second way
    lastNote.current = { at: now, px };
    if (++j.n > 6) return;
    const el = scroller.current, r = recent.current;
    const line = `list ${what} by ${Math.round(Math.abs(px))}px (view ${size?.v ?? el?.clientHeight ?? "?"}, content ${size?.c ?? el?.scrollHeight ?? "?"}, ${stick.current ? "at the bottom" : "reading higher up"}; ${now - r.at < 400 ? r.what : "the page had not changed just before"})`;
    if (Math.abs(px) >= 40) recordIncident("scroll jump", line); else crumb("scroll", line);
  }, []);
  const describeChange = (rs: MutationRecord[]) => {
    let add = 0, rem = 0; const kinds = new Set<string>();
    for (const r of rs) {
      add += r.addedNodes.length; rem += r.removedNodes.length;
      for (const n of [...r.addedNodes, ...r.removedNodes]) if (n instanceof HTMLElement) kinds.add(String(n.className || n.tagName).split(" ")[0] || n.tagName.toLowerCase());
      if (r.type === "attributes" && r.target instanceof HTMLElement) kinds.add(`${String(r.target.className || r.target.tagName).split(" ")[0]}[${r.attributeName}]`);
    }
    return `the page changed: +${add} -${rem} ${[...kinds].slice(0, 5).join(" ")}`.trim();
  };
  const seenTop = useRef(0);          // where the list was scrolled to when the message being read was last noted
  const remember = useCallback(() => { const el = scroller.current; anchor.current = el ? topMsg(el) : null; seenTop.current = el?.scrollTop ?? 0; if (el) lastMax.current = el.scrollHeight - el.clientHeight; }, []);
  const hold = useCallback(() => {
    const el = scroller.current, a = anchor.current; if (!el || !a) return;
    if (Math.abs(el.scrollTop - seenTop.current) > 0.5) { remember(); return; }       // you have scrolled since: that is where you are now, not something to undo
    const m = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(a.id)}"]`); if (!m) { remember(); return; }
    const d = m.getBoundingClientRect().top - el.getBoundingClientRect().top - a.y;
    if (Math.abs(d) >= 1) { el.scrollTop += d; ours.current = el.scrollTop; if (Math.abs(d) >= 20) crumb("scroll", `kept your place: the page above you changed by ${Math.round(Math.abs(d))}px (${recent.current.what || "no element change"})`); }
    remember();
  }, [remember]);
  useLayoutEffect(() => {
    const el = scroller.current; if (!el || !chat) return;
    const last = messages[messages.length - 1]?.id, prev = prevLast.current, wasOpen = opened.current === roomId;
    if (opened.current !== roomId) {
      opened.current = roomId;
      const div = st.openAtUnread ? el.querySelector("#unread-divider") : null;
      if (div) { (div as HTMLElement).scrollIntoView({ block: "center" }); stick.current = false; } else { stick.current = true; settle(); }
    } else if (stick.current || (last !== prev && messages[messages.length - 1]?.sender === user)) {
      // At the bottom, or you just sent something: follow. (Not on every change while the last message happens to be yours, which pulled you down while reading.)
      stick.current = true; settle();
    } else hold();
    // The page may have got shorter in this very update (a message taken away, an edit): that is noted too, a moment later so the page's own change report is in.
    const max = el.scrollHeight - el.clientHeight;
    if (wasOpen && stick.current && lastMax.current > 0 && lastMax.current - max >= 20) { const px = lastMax.current - max, size = { v: el.clientHeight, c: el.scrollHeight }; queueMicrotask(() => noteJump("shrank under you at the bottom", px, size)); }
    prevLast.current = last; remember();
  }, [roomId, messages, chat != null]); // eslint-disable-line react-hooks/exhaustive-deps
  // (Not resetting `opened` here: the layout effect above already treats a different room as a new opening, and clearing it after the first draw made the NEXT update count as opening the page again.)
  useEffect(() => { stick.current = true; setReplyTo(undefined); setEditing(undefined); }, [roomId]);
  useEffect(() => { warmUp(sendRoom); }, [sendRoom, chat?.encrypted]);
  // Pictures and videos change the chat's height as they load: stay at the newest message while you haven't scrolled up.
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const pin = (arg?: unknown) => {
      if (Array.isArray(arg) && arg[0] instanceof MutationRecord) recent.current = { at: Date.now(), what: describeChange(arg as MutationRecord[]) };
      const max = el.scrollHeight - el.clientHeight;      // (reading it makes the page lay out, so a shrink shows here)
      if (stick.current) { if (lastMax.current > 0 && lastMax.current - max >= 20) noteJump("shrank under you at the bottom", lastMax.current - max); toBottom(); } else hold();
      lastMax.current = max;
    };
    el.addEventListener("load", pin, true); el.addEventListener("loadedmetadata", pin, true);
    const ro = new ResizeObserver(pin); if (el.firstElementChild) ro.observe(el.firstElementChild); ro.observe(el);
    // Anything that changes inside the list (a placeholder turning into a player, an edit, a reaction, a message taken away) is dealt with straight away, before the next frame is
    // drawn, not a frame later: at the bottom the list goes back to the bottom, and reading higher up the message being read stays where it was.
    // (Plain class changes are left out: hovering a message toggles one, and a correction on every hover made the hover flicker. A change that matters to the layout comes with elements added or removed.)
    const mo = new MutationObserver(pin); mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style", "src", "width", "height"] });
    return () => { el.removeEventListener("load", pin, true); el.removeEventListener("loadedmetadata", pin, true); ro.disconnect(); mo.disconnect(); };
  }, [roomId, chat != null, hold]); // eslint-disable-line react-hooks/exhaustive-deps
  // Something changed the list's height before the next frame is drawn, and says so (the message box measuring itself, a picture taking its real size). If you were at the
  // bottom, go back there before anything is drawn. The message box measures itself by collapsing for an instant, which trims the scroll position without any lasting change of
  // size, so the size watcher above never sees it (this was the little up-and-down twitch).
  useEffect(() => { const f = () => { if (stick.current) toBottom(); }; window.addEventListener("pager:layout", f); return () => window.removeEventListener("pager:layout", f); }, [toBottom]);
  // Back from the tray or behind another window: show the newest message again.
  useEffect(() => { const w = () => { if (stick.current) settle(); }; window.addEventListener("pager:wake", w); return () => window.removeEventListener("pager:wake", w); }, [settle]);
  // A message only counts as read while you can see it: the window is in front and focused. Otherwise a message that arrives while Pager sits
  // in the tray (or behind another window) with this page open would be marked read at once, and the page list would never show it.
  const looking = () => attended();
  const mayMark = () => looking() && (st.markReadMode === "open" || (st.markReadMode === "scrolled" && stick.current));
  useEffect(() => { if (mayMark()) markRead(roomId); }, [roomId, messages.length, chat?.reactionUnread ?? 0, st.markReadMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onAttended(() => { if (mayMark()) markRead(roomId); }), [roomId, st.markReadMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Just after a chat opens, pictures, older messages and fonts keep moving the page; only a scroll that follows something you did (wheel, touch, keys, the scroll bar) may stop it following the newest message.
  const lastInput = useRef(0), openedAt = useRef(0);
  const touched = () => { lastInput.current = Date.now(); };
  useEffect(() => { openedAt.current = Date.now(); }, [roomId]);
  // The message options (react, reply, more) show while the pointer is anywhere in that message's row, in the empty space on either side too, not only over the bubble.
  const hoverRow = useRef<HTMLElement | null>(null), hoverRaf = useRef(0);
  const rowHover = (e: React.MouseEvent) => {
    const y = e.clientY; cancelAnimationFrame(hoverRaf.current);
    hoverRaf.current = requestAnimationFrame(() => {
      const el = scroller.current; if (!el) return;
      let hit: HTMLElement | null = null;
      for (const c of Array.from(el.children) as HTMLElement[]) {
        if (!c.classList.contains("msg")) continue;
        const r = c.getBoundingClientRect();
        if (y >= r.top - 1 && y <= r.bottom + 1) { hit = c; break; }
        if (r.top > y) break;
      }
      if (hit !== hoverRow.current) { hoverRow.current?.classList.remove("hovered"); hit?.classList.add("hovered"); hoverRow.current = hit; }
    });
  };
  const rowLeave = () => { cancelAnimationFrame(hoverRaf.current); hoverRow.current?.classList.remove("hovered"); hoverRow.current = null; };
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    if (Math.abs(el.scrollTop - ours.current) < 2) { remember(); return; } // our own scroll, not yours
    // A scroll you did not cause (the page changed height: pictures loading, the message box growing as you type) must not count as you scrolling up.
    if (Date.now() - lastInput.current > (Date.now() - openedAt.current < 4000 ? 800 : 1200)) { const d = el.scrollTop - seenTop.current; if (Math.abs(d) >= 20) noteJump(d < 0 ? "moved up on its own" : "moved down on its own", d); if (stick.current) toBottom(); else remember(); return; }
    remember();
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (stick.current && st.markReadMode === "scrolled") markRead(roomId);
    groupIds.forEach((id) => readingOlder(id, !stick.current));
    // Older messages are asked for well before the top is reached (two screens away) and keep coming while you are near it, so scrolling up does not run into the edge of what is loaded.
    const near = () => (scroller.current?.scrollTop ?? Infinity) < Math.max(600, (scroller.current?.clientHeight ?? 0) * 2);
    if (near()) groupIds.forEach((id) => loadOlder(id, 0, near));
  };
  useEffect(() => () => groupIds.forEach((id) => readingOlder(id, false)), [roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  // An empty or short chat never scrolls, so the check above never fires and its history would stay blank until a message arrived:
  // ask for older messages directly whenever there are few to show.
  useEffect(() => { const el = scroller.current; if (messages.length < 100 || (el && el.scrollHeight <= el.clientHeight + 40)) groupIds.forEach((id) => loadOlder(id)); }, [roomId, messages.length, groupIds.length]);
  const [showJump, setShowJump] = useState(false);
  useEffect(() => { const el = scroller.current; if (!el) return; const f = () => setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 400); el.addEventListener("scroll", f); return () => el.removeEventListener("scroll", f); }, [roomId]);

  const goToDate = async (ts: number) => {
    setPickDate(false); dateAbort.current?.abort();
    const abort = new AbortController(); dateAbort.current = abort;
    stick.current = false; setShortOfDate(false); setGoing({ ts, loaded: false });
    for (const id of groupIds) await loadWholeHistory(id, undefined, abort.signal, ts);
    if (abort.signal.aborted) return;
    // (The server stopped answering part way: say so rather than showing some other day as if it were the one asked for.)
    setShortOfDate(groupIds.some((id) => { const c = getState().chats[id]; return !!c && !c.reachedStart && !!c.messages.length && c.messages[0].ts >= ts; }));
    setGoing({ ts, loaded: true });
  };
  useEffect(() => {
    if (!going?.loaded) return;
    const target = messages.find((m) => m.ts >= going.ts) ?? messages[messages.length - 1];
    const el = target && scroller.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(target.id)}"]`);
    if (el) { touched(); stick.current = false; el.scrollIntoView({ block: "start" }); el.classList.add("flash"); window.setTimeout(() => el.classList.remove("flash"), 1800); remember(); }
    setGoing(undefined);
  }, [going, messages, remember]);
  // Tapping the quote on a reply takes you to the message it answers, loading older messages first if it is further back.
  const jumpTo = useCallback(async (id: string) => {
    for (let i = 0; i < 14; i++) {
      const target = scroller.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
      if (target) {
        stick.current = false;
        target.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        target.classList.add("flash"); window.setTimeout(() => target.classList.remove("flash"), 1800);
        return;
      }
      groupIds.forEach((g) => loadOlder(g));
      await new Promise((r) => window.setTimeout(r, 450));
    }
  }, [groupIds]);
  const openMsg = useCallback((m: Msg) => {
    if (m.type === "m.location" && m.geo) { const [lat, lon] = m.geo.replace("geo:", "").split(";")[0].split(","); if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return; window.open(`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`, "_blank", "noopener"); }
    else if (m.type === "m.image" && m.mxc && !m.sticker) setViewer(m.id);
    else if ((m.type === "m.file" || m.type === "m.video") && m.mxc) void download(m);
  }, []);


  // (All hooks stay above the early return below: a chat that disappears mid-update must not change how many hooks run.)
  // Pictures, videos, files and GIFs wait in the message box until you press send, so you can add more and write something with them.
  const [staged, setStaged] = useState<Staged[]>([]);
  useEffect(() => { setStaged((cur) => { cur.forEach((x) => x.preview && URL.revokeObjectURL(x.preview)); return []; }); }, [roomId]);
  // A page that never arrives (removed, or you left it) must say so instead of waiting forever.
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => { if (chat) { setGaveUp(false); return; } const t = window.setTimeout(() => setGaveUp(true), 12_000); return () => window.clearTimeout(t); }, [chat, roomId]);
  if (!chat) return (
    <section className="chat">
      <header className="chat-head"><IconButton icon={ArrowLeft} label="Back" onClick={onBack} className="back" /><div>{gaveUp ? "Couldn't open this page" : "Opening…"}</div></header>
      {gaveUp && <p className="muted pad">This page didn't open. It may have been removed, or you may have left it. Go back and try starting it again.</p>}
    </section>
  );
  const name = displayName(chat, user);
  const meta = networkMeta(chat.network);
  const attachFiles = (files: FileList | Array<File | Blob>, viewOnce = false, gif?: Gif) => setStaged((cur) => [...cur, ...Array.from(files).map((f) => stageOf(f, viewOnce, gif))]);
  const unstage = (id: string) => setStaged((cur) => { cur.filter((x) => x.id === id).forEach((x) => x.preview && URL.revokeObjectURL(x.preview)); return cur.filter((x) => x.id !== id); });
  const clearStaged = () => setStaged((cur) => { cur.forEach((x) => x.preview && URL.revokeObjectURL(x.preview)); return []; });   // (the previews were never let go of after a send)

  return (
    <section className={"chat" + (infoOpen ? " with-info" : "")} onDragEnter={(e) => { if (!hasFiles(e)) return; dragDepth.current++; setDragging(true); }} onDragOver={(e) => { if (hasFiles(e)) e.preventDefault(); }} onDragLeave={(e) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }} onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDragging(false); attachFiles(e.dataTransfer.files); }}>
      <div className="chat-col">
        <Effects key={chat.id} messages={messages} />
        <header className="chat-head">
          <IconButton icon={ArrowLeft} label="Back" onClick={onBack} className="back" />
          {dsk ? <DesktopHead chat={chat} name={name} st={st} nav={nav} roomId={roomId} merged={!!merged} /> : (
          <button className="head-id" onClick={() => setInfoOpen(!infoOpen)}>
            {st.showAvatars && <Avatar name={name} mxc={chat.avatarMxc} size={40} network={st.showNetworkBadges ? chat.network : undefined} />}
            <div>
              <div className="chat-title">{name}</div>
              {<div className="chat-sub"><i style={{ background: merged ? "var(--accent)" : meta.color }} />{merged ? `${groupIds.length} networks together` : meta.label}{chat.encrypted ? <span className="enc-badge" title="End-to-end encrypted"> · <Lock size={11} /> Encrypted</span> : null}{isGroup(chat) ? ` · ${peopleCount(chat)} members` : ""}</div>}
            </div>
          </button>)}
          <CallButton chats={groupIds.map((id) => allChats[id]).filter((c): c is ChatState => !!c)} />
          <IconButton icon={Search} label="Search in page (Ctrl+F)" onClick={() => nav(`search:${roomId}`)} />
          <IconButton icon={Info} label="Page info" onClick={() => setInfoOpen(!infoOpen)} active={infoOpen} className="info-toggle" />
        </header>

        <LinkedBar chat={chat} nav={nav} roomId={roomId} merged={!!merged} />
        <div className={"timeline wp-" + st.wallpaper} ref={scroller} onScroll={onScroll} onMouseMove={rowHover} onMouseLeave={rowLeave} onWheel={touched} onTouchStart={touched} onTouchMove={touched} onPointerDown={touched} onPointerMove={(e) => { if (e.buttons) touched(); }} onKeyDown={touched}>
          {items.map((it) => it.kind === "day" ? <div key={it.key} className="day"><button type="button" title="Jump to a date" onClick={() => setPickDate(true)}>{it.label}</button></div>
            : it.kind === "hole" ? <div key={it.key} className="hole-row" role="status"><span>Loading the messages in between…</span></div>
            : it.kind === "unread" ? <div key={it.key} id="unread-divider" className="unread-divider"><span>New messages</span></div>
            : <MessageRow key={it.key} chat={chat} msg={it.msg} first={it.first} last={it.last} group={group} mine={it.msg.sender === user} read={it.index <= readIndex} delivered={it.index <= deliveredIndex} latestMine={it.msg.id === latestMine} reply={it.msg.replyTo ? byId.get(it.msg.replyTo) : undefined}
                st={st} starred={stars.some((s) => s.eventId === it.msg.id)} onMenu={(x, y) => setMenu({ msg: it.msg, x, y })} onOpen={() => openMsg(it.msg)} onWho={(key) => setWho({ msg: it.msg, key })}
                onReact={(key) => react(roomId, it.msg.id, key)} onReply={() => { setReplyTo(it.msg); setEditing(undefined); }}
                onVote={(ids) => votePoll(roomId, it.msg.id, ids)} onEndPoll={() => endPoll(roomId, it.msg.id)} onJump={jumpTo} />)}
        </div>
        {going && <div className="date-going" role="status"><span>Loading back to {new Date(going.ts).toLocaleDateString()}…</span><button className="link" onClick={() => { dateAbort.current?.abort(); setGoing(undefined); }}>Stop</button></div>}
        {shortOfDate && <div className="date-going" role="status"><span>Could not load that far back. Showing the oldest messages loaded.</span><button className="link" onClick={() => setShortOfDate(false)}>OK</button></div>}
        {pickDate && <Modal title="Jump to a date" onClose={() => setPickDate(false)}>
          <div className="stack">
            <label>Date<input type="date" max={new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10)} value={dateValue} onChange={(e) => setDateValue(e.target.value)} /></label>
            <button className="primary" disabled={dayStart(dateValue) === undefined} onClick={() => void goToDate(dayStart(dateValue)!)}>Jump</button>
          </div>
        </Modal>}
        {showJump && <button className="jump" onClick={() => { stick.current = true; touched(); scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: st.reduceMotion ? "auto" : "smooth" }); }} aria-label="Jump to latest"><ChevronDown size={20} /></button>}

        {merged && <ViaPick ids={groupIds} current={sendRoom} onPick={setVia} />}
        <Composer roomId={roomId} sendTo={sendRoom} chat={chat} replyTo={replyTo} editing={editing} st={st} group={group} nav={nav} onClearReply={() => setReplyTo(undefined)} onClearEdit={() => setEditing(undefined)} onFiles={attachFiles} staged={staged} onUnstage={unstage} onSent={clearStaged} />
        {dragging && <div className="drop-hint">Drop to add to your message</div>}
      </div>

      {infoOpen && <InfoPanel chat={chat} nav={nav} onClose={() => setInfoOpen(false)} onViewImage={setViewer} onJumpDate={() => setPickDate(true)} />}

      {menu && (
        <div className="ctx-backdrop" onClick={() => setMenu(undefined)} onContextMenu={(e) => { e.preventDefault(); setMenu(undefined); }}>
          <div className="menu ctx msg-menu" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 290)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 440)) }} onClick={(e) => e.stopPropagation()}>
            <div className="quick">
              {st.quickReactions.map((e) => <button key={e} onClick={() => { react(roomId, menu.msg.id, e); setMenu(undefined); }}>{e}</button>)}
              <button className="more" onClick={() => { setPicker(menu.msg); setMenu(undefined); }} aria-label="More reactions"><Plus size={18} /></button>
            </div>
            <MenuItems roomId={roomId} m={menu.msg} mine={menu.msg.sender === user} starred={stars.some((s) => s.eventId === menu.msg.id)} dev={st.developerMode} close={() => setMenu(undefined)}
              onReply={() => { setReplyTo(menu.msg); setEditing(undefined); }} onEdit={() => { setEditing(menu.msg); setReplyTo(undefined); }} onForward={() => onForward(menu.msg)}
              onDetails={() => setDetails(menu.msg)} onDelete={() => (st.confirmDelete ? setConfirmDel(menu.msg) : remove(roomId, menu.msg.id))} />
          </div>
        </div>
      )}
      {picker && <EmojiPicker recent={st.recentEmoji} onPick={(e) => { react(roomId, picker.id, e); setPicker(undefined); }} onClose={() => setPicker(undefined)} />}
      {who && (
        <Modal title={`${who.key}  ${chat.reactions[who.msg.id]?.[who.key]?.length ?? 0}`} onClose={() => setWho(undefined)}>
          <div className="stack">{(chat.reactions[who.msg.id]?.[who.key] ?? []).map((u) => <div key={u} className="who"><Avatar name={nameOf(chat, u)} size={32} />{u === user ? "You" : nameOf(chat, u)}</div>)}</div>
          {chat.reactions[who.msg.id]?.[who.key]?.includes(user) && <button className="link" onClick={() => { react(roomId, who.msg.id, who.key); setWho(undefined); }}>Remove my reaction</button>}
        </Modal>
      )}
      {details && (
        <Modal title="Message details" onClose={() => setDetails(undefined)}>
          <dl className="details">
            <dt>From</dt><dd>{nameOf(chat, details.sender)}</dd><dt>Sent</dt><dd>{fullTime(details.ts)}</dd>{details.edited ? <><dt>Edited</dt><dd>Yes</dd></> : null}<dt>Type</dt><dd>{details.type}</dd>
            <dt>Status</dt><dd>{details.status === STATUS_SENT ? "Sent" : details.status === STATUS_FAILED ? "Failed" : "Sending"}</dd>{details.size ? <><dt>Size</dt><dd>{humanSize(details.size)}</dd></> : null}
            {details.sender === user && details.status === STATUS_SENT && (() => {
              const readers = readersOf(chat, details.id, user);
              return readers.length
                ? <><dt>Read</dt><dd>{readers.map((r) => <div key={r.user}>{nameOf(chat, r.user)}{r.ts ? ` · ${fullTime(r.ts)}` : ""}</div>)}</dd></>
                : <><dt>Read</dt><dd>Not yet</dd></>;
            })()}
            {details.sender === user && chat.network !== "matrix" && <><dt>Delivery</dt><dd className="muted">{networkMeta(chat.network).label} doesn't report delivery through the bridge. Pager shows when someone has read it.</dd></>}
            {st.developerMode && <><dt>Event ID</dt><dd className="mono">{details.id}</dd></>}
          </dl>
        </Modal>
      )}
      {confirmDel && (
        <Modal title="Delete message?" onClose={() => setConfirmDel(undefined)}>
          <p className="muted">It will be removed for everyone in the page where the network allows it.</p>
          <div className="row-end"><button className="link" onClick={() => setConfirmDel(undefined)}>Cancel</button><button className="primary danger" onClick={() => { remove(roomId, confirmDel.id); setConfirmDel(undefined); }}>Delete</button></div>
        </Modal>
      )}
      {viewer && <ImageViewer images={images} startId={viewer} chat={chat} onClose={() => setViewer(undefined)} />}
    </section>
  );
}

async function openInTab(m: Msg) {
  if (!m.mxc) return;
  const u = await mediaUrl(m.mxc); if (u) window.open(u, "_blank", "noopener");
}

async function copyImage(m: Msg) {
  if (!m.mxc) return;
  try {
    const u = await mediaUrl(m.mxc); if (!u) return;
    const blob = await (await fetch(u)).blob();
    // The clipboard only takes PNG, so convert other formats through a canvas.
    const png = blob.type === "image/png" ? blob : await new Promise<Blob>((res, rej) => {
      const img = new Image(); img.onload = () => { const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext("2d")!.drawImage(img, 0, 0); c.toBlob((b) => (b ? res(b) : rej(new Error("no image"))), "image/png"); }; img.onerror = rej; img.src = u;
    });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  } catch { /* the browser refused; nothing to copy */ }
}

async function download(m: Msg) {
  if (!m.mxc) return;
  const u = await mediaUrl(m.mxc); if (!u) return;
  const a = document.createElement("a"); a.href = u; a.download = m.body || "file"; a.click();
}

function MenuItems({ roomId, m, mine, starred, dev, close, onReply, onEdit, onForward, onDelete, onDetails }: { roomId: string; m: Msg; mine: boolean; starred: boolean; dev: boolean; close: () => void; onReply: () => void; onEdit: () => void; onForward: () => void; onDelete: () => void; onDetails: () => void }) {
  const run = (f: () => void) => () => { f(); close(); };
  const Item = ({ icon: I, label, f, danger }: { icon: React.ComponentType<{ size?: number }>; label: string; f: () => void; danger?: boolean }) => <button className={danger ? "danger" : ""} onClick={run(f)}><I size={18} />{label}</button>;
  return (
    <>
      <Item icon={Reply} label="Reply" f={onReply} />
      <Item icon={Forward} label="Forward" f={onForward} />
      {["m.text", "m.notice", "m.emote"].includes(m.type) && <Item icon={Copy} label="Copy text" f={() => void navigator.clipboard.writeText(m.body)} />}
      <Item icon={Star} label={starred ? "Remove star" : "Star"} f={() => toggleStar(roomId, m)} />
      {m.mxc && !["m.text", "m.notice", "m.emote"].includes(m.type) && <Item icon={Download} label="Save" f={() => void download(m)} />}
      {m.mxc && m.type !== "m.file" && !window.pagerDesktop && <Item icon={ExternalLink} label="Open in new tab" f={() => void openInTab(m)} />}
      {m.type === "m.image" && m.mxc && <Item icon={Copy} label="Copy image" f={() => void copyImage(m)} />}
      {typeof navigator.share === "function" && ["m.text", "m.notice", "m.emote"].includes(m.type) && <Item icon={Share2} label="Share text" f={() => void navigator.share({ text: m.body }).catch(() => {})} />}
      {m.type === "m.image" && m.mxc && <Item icon={Smile} label="Save as sticker" f={() => void saveAsSticker(m)} />}
      {mine && m.type === "m.text" && m.status === STATUS_SENT && <Item icon={Pencil} label="Edit" f={onEdit} />}
      <Item icon={Info} label="Details" f={onDetails} />
      {dev && <Item icon={Code2} label="Copy event ID" f={() => void navigator.clipboard.writeText(m.id)} />}
      {mine && m.status === STATUS_SENT && <Item icon={Trash2} label="Delete" f={onDelete} danger />}
    </>
  );
}

// ---- Composer ----------------------------------------------------------------------------------------

/** Something waiting in the message box to be sent. */
interface Staged { id: string; file: File | Blob; name: string; viewOnce: boolean; kind: "image" | "video" | "file"; preview?: string; gif?: boolean; w?: number; h?: number }
let stagedCount = 0;
function stageOf(f: File | Blob, viewOnce = false, gif?: Gif): Staged {
  const mime = f.type || "", name = (f as File).name || "file";
  const kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "file";
  return { id: `st${++stagedCount}`, file: f, name, viewOnce, kind, preview: kind === "file" ? undefined : URL.createObjectURL(f), gif: !!gif || mime === "image/gif", w: gif?.w || undefined, h: gif?.h || undefined };
}

function Composer({ roomId, sendTo, chat, replyTo, editing, st, group, nav, onClearReply, onClearEdit, onFiles, staged, onUnstage, onSent }: {
  roomId: string; sendTo?: string; chat: ChatState; replyTo?: Msg; editing?: Msg; st: AppSettings; group: boolean; nav: Nav; onClearReply: () => void; onClearEdit: () => void; onFiles: (f: Array<File | Blob>, viewOnce?: boolean, gif?: Gif) => void; staged: Staged[]; onUnstage: (id: string) => void; onSent: () => void;
}) {
  const [text, setText] = useState(() => getState().drafts[roomId] ?? "");
  const [attach, setAttach] = useState(false);
  const [sheet, setSheet] = useState<AttachKind>();
  const [emoji, setEmoji] = useState(false);
  const [later, setLater] = useState(false);
  const holdLater = useRef(0), skipClick = useRef(false);
  const [error, setError] = useState<string>();
  const [rec, setRec] = useState<{ ms: number } | null>(null);
  const mentionIds = useRef(new Map<string, string>());
  const ta = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const attnPic = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const recorder = useRef<{ mr: MediaRecorder; stream: MediaStream; cancel?: boolean } | undefined>(undefined);
  const user = me();
  const target = sendTo ?? roomId;

  useEffect(() => { setText(getState().drafts[roomId] ?? ""); mentionIds.current.clear(); }, [roomId]);
  useEffect(() => { if (editing) { setText(editing.body); ta.current?.focus(); } }, [editing]);
  useEffect(() => { if (replyTo) ta.current?.focus(); }, [replyTo]);
  useEffect(() => { ta.current?.focus(); }, [roomId]);
  useEffect(() => {
    if (text.trim()) typing(roomId, true); else typing(roomId, false);
    const t = setTimeout(() => { if (!editing) setDraft(roomId, text); }, 500);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // The draft is saved half a second after you stop typing; leaving the page (or the chat closing) inside that half second used to throw it away. Save it on the way out.
  const live = useRef({ text, editing }); live.current = { text, editing };
  useEffect(() => () => { typing(roomId, false); if (!live.current.editing) setDraft(roomId, live.current.text); }, [roomId]);
  // The box grows with what you type. It is measured again when its width changes (opening a page, adding an attachment), because a box
  // measured before it has its width wraps even the placeholder and comes out tall.
  const fitBox = useCallback(() => {
    const el = ta.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight + 2, 168)}px`;
    // (Every time, not only when the height changed: the collapse in between trims the list's scroll position even when the box ends up the same height.)
    window.dispatchEvent(new Event("pager:layout"));
  }, []);
  useLayoutEffect(fitBox, [text, staged.length, roomId, fitBox]);
  useEffect(() => { const el = ta.current; if (!el || typeof ResizeObserver === "undefined") return; const ro = new ResizeObserver(fitBox); ro.observe(el); return () => ro.disconnect(); }, [fitBox, roomId]);

  const token = st.mentionSuggestions && group ? /(?:^|\s)@([^\s@]*)$/.exec(text)?.[1] : undefined;
  const people = token === undefined ? [] : Object.entries(chat.members).filter(([id, n]) => id !== user && n.toLowerCase().includes(token.toLowerCase())).slice(0, 8);

  // You are plainly looking at this page when you reply, click in the message box or type in it: it counts as read (when the setting is on), even if you have not scrolled to the newest message.
  const readOnUse = () => { if (st.markReadOnReply) markRead(roomId); };
  function submit() {
    const body = text.trim(); if (!body && !staged.length) return;
    readOnUse();
    if (!editing && staged.length) {
      // The words go with the first item; the rest follow on their own.
      // However the sending goes, the composer must come back to its normal state: files left staged keep "Send later" switched off.
      try { staged.forEach((x, i) => sendFile(target, x.file, x.name, { viewOnce: x.viewOnce, ...(i === 0 && body ? { caption: body } : {}), ...(i === 0 && replyTo ? { replyTo: replyTo.id } : {}), ...(x.w ? { w: x.w, h: x.h } : {}) })); }
      finally { onSent(); setText(""); setDraft(roomId, ""); mentionIds.current.clear(); onClearReply(); onClearEdit(); }
      return;
    }
    if (editing) edit(roomId, editing.id, body);
    else send(target, body, replyTo?.id, [...mentionIds.current].filter(([n]) => body.includes(`@${n}`)).map(([, id]) => id));
    setText(""); mentionIds.current.clear(); onClearReply(); onClearEdit();
  }
  const sendKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && (st.enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === "Escape") { onClearReply(); onClearEdit(); if (editing) setText(""); }
  };

  async function startRec() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // m4a (AAC) is the one format every chat app and bridge can take; otherwise Ogg/Opus, otherwise whatever the browser records (that gets converted when it is sent).
      const mimeType = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
      const mr = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const start = Date.now();
      const timer = window.setInterval(() => setRec({ ms: Date.now() - start }), 200);
      const replyId = replyTo?.id;      // a voice message sent while replying answers that message
      mr.onstop = () => {
        window.clearInterval(timer); stream.getTracks().forEach((t) => t.stop());
        const ms = Date.now() - start, r = recorder.current; recorder.current = undefined; setRec(null);
        if (!r || r.cancel || ms < 700) return;
        const type = mr.mimeType.split(";")[0] || "audio/webm";
        sendFile(target, new Blob(chunks, { type }), `voice-message.${type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm"}`, { voice: true, durationMs: ms, ...(replyId ? { replyTo: replyId } : {}) }); onClearReply();
      };
      recorder.current = { mr, stream }; setRec({ ms: 0 }); mr.start();
    } catch { setError("Couldn't access the microphone."); }
  }
  const stopRec = (cancel: boolean) => { const r = recorder.current; if (!r) return; r.cancel = cancel; r.mr.stop(); };
  // Push to talk: hold the microphone to record and let go to send, or slide away to the left to cancel. A quick tap keeps recording until you press send.
  const hold = useRef<{ at: number; x: number; released?: boolean } | undefined>(undefined);
  const [holdDx, setHoldDx] = useState(0);
  const pttDown = async (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    hold.current = { at: Date.now(), x: e.clientX }; setHoldDx(0);
    await startRec();
    if (hold.current?.released) pttUpNow(hold.current);
  };
  const pttMove = (e: React.PointerEvent) => { if (hold.current && !hold.current.released) setHoldDx(Math.min(0, e.clientX - hold.current.x)); };
  const pttUpNow = (h: { at: number; x: number }) => {
    const long = Date.now() - h.at > 450, cancel = holdDx < -80;
    hold.current = undefined; setHoldDx(0);
    if (long) stopRec(cancel);
  };
  const pttUp = () => { const h = hold.current; if (!h) return; if (!recorder.current) { h.released = true; return; } pttUpNow(h); };

  // The Linux desktop app has no location service of its own (it would need a key from Google), so say that instead of a bare "couldn't".
  const noLocation = () => setError(window.pagerDesktop?.platform === "linux" ? "This computer can't tell Pager where it is. Share a location from your phone instead." : "Couldn't get your location. Check that location is allowed for Pager in your system settings.");
  const where = () => navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => sendLocation(target, p.coords.latitude, p.coords.longitude), noLocation, { timeout: 10000 }) : noLocation();
  const pick = (k: AttachKind) => {
    setAttach(false);
    if (k === "viewonce") { once.current = true; photos.current?.click(); }
    else if (k === "photos") photos.current?.click();
    else if (k === "camera") camera.current?.click();
    else if (k === "file") files.current?.click();
    else if (k === "emoji") setEmoji(true);
    else if (k === "location") where();
    else setSheet(k);
  };
  const once = useRef(false); // the next pictures are sent as view-once
  const hasText = text.trim().length > 0 || (!editing && staged.length > 0);
  const input = (ref: React.RefObject<HTMLInputElement | null>, accept?: string, capture?: boolean) => (
    <input ref={ref} type="file" multiple={!capture} accept={accept} {...(capture ? { capture: "environment" } : {})} hidden onChange={(e) => { if (e.target.files) onFiles(Array.from(e.target.files), once.current); once.current = false; e.target.value = ""; }} />
  );

  return (
    <div className="composer-wrap">
      {/* Who is typing floats just above the message box instead of sitting in the list: dots that take room in the list, and leave when the message arrives, pulled the page up each time. */}
      {chat.typing.length > 0 && <div className="typing-float" aria-live="polite" aria-label={`${chat.typing.map((u) => nameOf(chat, u)).join(", ")} typing`}>{group && <b>{chat.typing.map((u) => nameOf(chat, u)).join(", ")}</b>}<TypingDots /></div>}
      {replyTo && <div className="banner-bar"><div><b>Replying to {nameOf(chat, replyTo.sender)}</b><span>{previewOf(replyTo)}</span></div><IconButton icon={X} label="Dismiss" onClick={onClearReply} /></div>}
      {editing && <div className="banner-bar"><div><b>Editing message</b><span>{editing.body}</span></div><IconButton icon={X} label="Dismiss" onClick={() => { onClearEdit(); setText(""); }} /></div>}
      {people.length > 0 && <div className="mentions">{people.map(([id, n]) => <button key={id} onClick={() => { setText(text.slice(0, text.length - token!.length - 1) + `@${n} `); mentionIds.current.set(n, id); ta.current?.focus(); }}><Avatar name={n} size={22} />@{n}</button>)}</div>}
      {error && <div className="error pad" onClick={() => setError(undefined)}>{error}</div>}
      {input(files)}{input(photos, "image/*,video/*")}{input(camera, "image/*", true)}
      {rec ? (
        <div className="composer rec"><IconButton icon={Trash2} label="Cancel recording" onClick={() => stopRec(true)} /><i className="rec-dot" /><span className="grow">{hold.current && holdDx < -80 ? "Let go to cancel" : hold.current ? "Let go to send · slide left to cancel · " : ""}Recording {Math.floor(rec.ms / 60000)}:{String(Math.floor(rec.ms / 1000) % 60).padStart(2, "0")}</span><button className="send" onClick={() => stopRec(false)} aria-label="Send voice message"><Send size={18} /></button></div>
      ) : (
        <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="menu-wrap">
            <IconButton icon={Plus} label="Attach" onClick={() => setAttach(!attach)} active={attach} className="plus" />
            {attach && <AttachMenu onPick={pick} onClose={() => setAttach(false)} canViewOnce={chat.network === "signal"} />}
          </div>
          <div className="field has-tray">
            {staged.length > 0 && !editing && (
              <div className="staged" role="list" aria-label="Ready to send">
                {staged.map((x) => (
                  <div key={x.id} className="staged-item" role="listitem" title={x.name}>
                    {x.preview && x.kind === "image" ? <img src={x.preview} alt={x.name} /> : x.preview && x.kind === "video" ? <video src={x.preview} muted /> : <span className="staged-file"><FileText size={22} /><small>{x.name}</small></span>}
                    {x.kind === "video" && <span className="staged-badge"><Video size={12} /></span>}
                    {x.gif && <span className="staged-badge">GIF</span>}
                    <button type="button" className="staged-x" aria-label={`Remove ${x.name}`} onClick={() => onUnstage(x.id)}><X size={14} /></button>
                  </div>
                ))}
              </div>
            )}
            <div className="field-row">
            <textarea ref={ta} rows={1} placeholder={staged.length && !editing ? "Add a message…" : `Message ${placeholderName(chat)}`} value={text} onMouseDown={readOnUse} onChange={(e) => { setText(e.target.value); if (e.target.value) readOnUse(); }} onKeyDown={sendKey} spellCheck
              onPaste={(e) => { const fs = Array.from(e.clipboardData.files); if (fs.length) { e.preventDefault(); onFiles(fs); } }} />
            <IconButton icon={Smile} label="Emoji" onClick={() => setEmoji(true)} />
            </div>
          </div>
          {/* Send and Send later: one oval that is always there (no jumping about while you type); the clock end waits until there is something to send. */}
          <div className="send-group">
            {hasText ? <button key="send" className="send" aria-label="Send" title="Send (right-click or hold to send later)" onContextMenu={(e) => { if (!editing && !staged.length) { e.preventDefault(); setLater(true); } }} onPointerDown={() => { skipClick.current = false; if (editing || staged.length) return; holdLater.current = window.setTimeout(() => { holdLater.current = 0; skipClick.current = true; setLater(true); }, 600); }} onPointerUp={() => window.clearTimeout(holdLater.current)} onPointerLeave={() => window.clearTimeout(holdLater.current)} onClick={(e) => { if (skipClick.current) { skipClick.current = false; e.preventDefault(); } }}><Send size={18} /></button> : <button key="mic" type="button" className="send" onPointerDown={pttDown} onPointerMove={pttMove} onPointerUp={pttUp} onPointerCancel={() => { hold.current = undefined; setHoldDx(0); }} onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); void startRec(); } }} aria-label="Record voice message: hold to talk, or tap to start" title="Hold to talk, let go to send. Tap to start and stop." style={{ touchAction: "none" }}><Mic size={18} /></button>}
            <button type="button" className="send-more" disabled={!hasText || !!editing || staged.length > 0} onClick={() => setLater(true)} title={staged.length > 0 && !editing ? "Send later is for text only: take the files off to use it" : "Send later"} aria-label="Send later"><Clock size={16} /></button>
          </div>
        </form>
      )}
      {emoji && <EmojiPicker recent={st.recentEmoji} onPick={(e) => { setText(text + e); setEmoji(false); ta.current?.focus(); }} onClose={() => setEmoji(false)} />}
      {sheet === "gif" && <GifModal onPick={(g) => { void gifFile(g).then((f) => onFiles([f], false, g)).catch((e) => setError(e.message)); }} onSettings={() => { setSheet(undefined); nav("settings/media"); }} onClose={() => setSheet(undefined)} />}
      {sheet === "stickers" && <StickerModal roomId={roomId} onPick={(s) => { sendSticker(target, s); setSheet(undefined); }} onClose={() => setSheet(undefined)} />}
      {sheet === "saved" && <SavedRepliesModal onPick={(r) => { setText((t) => (t.trim() ? `${t.trimEnd()} ${r}` : r)); setSheet(undefined); ta.current?.focus(); }} onClose={() => setSheet(undefined)} />}
      {sheet === "attention" && <AttentionModal onSend={(k) => { sendAttention(target, k); setSheet(undefined); }} onPicture={() => { setSheet(undefined); attnPic.current?.click(); }} onClose={() => setSheet(undefined)} />}
      <input ref={attnPic} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) sendFile(target, f, f.name, { attention: "image", caption: "🔔 Look at this!" }); e.target.value = ""; }} />
      {sheet === "poll" && <PollModal onCreate={(q, a, max, disclosed) => { sendPoll(target, q, a, max, disclosed); setSheet(undefined); }} onClose={() => setSheet(undefined)} />}
      {sheet === "contact" && <ContactModal onSend={(n, p) => { sendContact(target, n, p); setSheet(undefined); }} onClose={() => setSheet(undefined)} />}
      {later && <WhenModal title="Send later" onClose={() => setLater(false)} onPick={async (at) => { setLater(false); const err = await schedule(target, text.trim(), Math.max(5000, at - Date.now())); if (err) setError(err); else { setText(""); onClearReply(); } }} />}
    </div>
  );
}

// ---- Photo viewer --------------------------------------------------------------------------------------

function ImageViewer({ images, startId, chat, onClose }: { images: Msg[]; startId: string; chat: ChatState; onClose: () => void }) {
  const [i, setI] = useState(Math.max(0, images.findIndex((m) => m.id === startId)));
  const [zoom, setZoom] = useState(false);
  const m = images[i];
  const src = useMxc(m?.mxc, 0);
  const step = (d: number) => { setI((x) => Math.min(images.length - 1, Math.max(0, x + d))); setZoom(false); };
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowLeft") step(-1); else if (e.key === "ArrowRight") step(1); };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  }, [images.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m) return null;
  return (
    <div className="viewer" onClick={onClose}>
      <div className="viewer-top" onClick={(e) => e.stopPropagation()}>
        <IconButton icon={X} label="Close" onClick={onClose} />
        <div><b>{nameOf(chat, m.sender)}</b><small>{i + 1} of {images.length} · {new Date(m.ts).toLocaleString()}</small></div>
        <span className="grow" />
        <IconButton icon={Download} label="Download" onClick={() => void download(m)} />
      </div>
      {i > 0 && <button className="nav-arrow left" onClick={(e) => { e.stopPropagation(); step(-1); }} aria-label="Previous"><ChevronLeft size={28} /></button>}
      {i < images.length - 1 && <button className="nav-arrow right" onClick={(e) => { e.stopPropagation(); step(1); }} aria-label="Next"><ChevronRight size={28} /></button>}
      <div className="viewer-stage">{src ? <img src={src} alt={m.body} className={zoom ? "zoom" : ""} onClick={(e) => { e.stopPropagation(); setZoom(!zoom); }} /> : <p>Loading…</p>}</div>
    </div>
  );
}

// ---- Info drawer ----------------------------------------------------------------------------------------

function InfoPanel({ chat, nav, onClose, onViewImage, onJumpDate }: { chat: ChatState; nav: Nav; onClose: () => void; onViewImage: (id: string) => void; onJumpDate?: () => void }) {
  const user = me();
  const dsk = true;
  const muted = useStore((s) => s.muted.includes(chat.id));
  const [list, setList] = useState<Record<string, string>>();
  const [muteDlg, setMuteDlg] = useState(false);
  const [when, setWhen] = useState<"remind" | "snooze">();
  const [encDlg, setEncDlg] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const stg = useSettings();
  const canSource = (["signal", "whatsapp", "gmessages"].includes(chat.network));
  const [atSource, setAtSource] = useState(stg.deleteAtSource);
  const [hist, setHist] = useState<{ n: number; done?: boolean }>();
  const [notifDlg, setNotifDlg] = useState(false);
  const st = useSettings();
  const [tab, setTab] = useState<"photos" | "links" | "files">("photos");
  useEffect(() => { void members(chat.id).then(setList); }, [chat.id]);
  const people = useMemo(() => realPeople(list ?? chat.members), [list, chat.members]);
  const infoFaces = useMemo(() => groupFaces({ ...chat, members: list ?? chat.members }, user), [chat, list, user]);
  const name = displayName(chat, user);
  const photos = useMemo(() => chat.messages.filter((m) => m.type === "m.image" && m.mxc && !m.sticker).reverse(), [chat.messages]);
  const links = useMemo(() => chat.messages.flatMap((m) => { const u = firstUrl(m.body); return u ? [{ m, u }] : []; }).reverse(), [chat.messages]);
  const files = useMemo(() => chat.messages.filter((m) => ["m.file", "m.audio", "m.video"].includes(m.type)).reverse(), [chat.messages]);
  const left = muted ? muteLeft(chat.id) : undefined;
  const labels = labelsOf(chat);
  return (
    <aside className="info">
      <header><b>Page info</b><IconButton icon={X} label="Close" onClick={onClose} /></header>
      <div className="info-body">
        <div className="info-id">{isGroup(chat) && !chat.avatarMxc && infoFaces.length > 1 ? <GroupAvatar faces={infoFaces} size={88} /> : <Avatar name={name} mxc={chat.avatarMxc} size={88} network={chat.network} />}<h3>{name}</h3>{!dsk && <small>{networkMeta(chat.network).label}{isGroup(chat) ? ` · ${peopleCount(chat)} members` : ""}</small>}{dsk && isGroup(chat) && <small>{people.length || peopleCount(chat)} people</small>}
          {dsk ? <RenameForMe chat={chat} name={name} /> : isGroup(chat) && <button className="link" onClick={() => { const n = prompt("Rename group", chat.name); if (n?.trim()) rename(chat.id, n.trim()); }}>Rename group</button>}</div>
        {dsk && <div className="info-net"><span className="dot" style={{ background: networkMeta(chat.network).color }} />{networkMeta(chat.network).label}</div>}
        {!isGroup(chat) && <LinkControls chat={chat} />}
        <div className="pad"><button className="link" disabled={!!hist && !hist.done} onClick={() => { setHist({ n: chat.messages.length }); void loadWholeHistory(chat.id, (n) => setHist({ n })).then((done) => setHist((h) => ({ n: h?.n ?? 0, done: true, ...(done ? {} : {}) }))); }}>{hist && !hist.done ? `Loading everything… ${hist.n} messages` : hist?.done ? `Done: ${hist.n} messages on this device` : "Load this page's full history"}</button></div>
        <div className="quick-actions">
          <button onClick={() => nav(`search:${chat.id}`)}><span><Search size={20} /></span>Search</button>
          <button className={isPinned(chat) ? "on" : ""} onClick={() => pin(chat.id, !isPinned(chat))}><span><Pin size={20} /></span>{isPinned(chat) ? "Unpin" : "Pin"}</button>
          <button className={muted ? "on" : ""} onClick={() => (muted ? setMuted(chat.id, false) : setMuteDlg(true))}><span><BellOff size={20} /></span>{muted ? "Unmute" : "Mute"}</button>
          <button onClick={() => setWhen("remind")}><span><AlarmClock size={20} /></span>Remind</button>
        </div>
        <div className="group-card flat">
          <div className="toggle"><span>Low priority<small>Quiet, except @mentions and replies</small></span><Switch checked={isLowPriority(chat)} onChange={(v) => setLowPriority(chat.id, v)} /></div>
          <div className="toggle"><span>Archived</span><Switch checked={isArchived(chat)} onChange={(v) => setTag(chat.id, "u.archived", v)} /></div>
          <div className="toggle"><span>Marked unread</span><Switch checked={chat.markedUnread} onChange={(v) => markUnread(chat.id, v)} /></div>
          {muted && left && left > 0 && <small className="pad">Muted for {Math.ceil(left / 3.6e6)} more hour(s)</small>}
        </div>
        <SheetItem icon={Tag} label="Labels" hint={labels.length ? labels.join(", ") : "None"} onClick={() => nav(`settings/labels`)} />
        {!chat.encrypted && <SheetItem icon={Lock} label="Turn on encryption" hint="Messages from now on are end-to-end encrypted" onClick={() => setEncDlg(true)} />}
        {chat.encrypted && <SheetItem icon={Lock} label="Encrypted" hint="End-to-end encrypted. This can't be turned off" onClick={() => {}} />}
        <SheetItem icon={Bell} label="Notifications" hint={notifSummary(chatNotifPrefs(chat.id))} onClick={() => setNotifDlg(true)} />
        {onJumpDate && <SheetItem icon={CalendarDays} label="Jump to a date" hint="Go back to the messages from one day" onClick={() => { onClose(); onJumpDate(); }} />}
        <SheetItem icon={Hourglass} label="Snooze…" hint="Hide this page and bring it back later" onClick={() => setWhen("snooze")} />
        <div className="tabs flat">{(["photos", "links", "files"] as const).map((t) => <button key={t} className={"tab" + (tab === t ? " on" : "")} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)} {t === "photos" ? photos.length : t === "links" ? links.length : files.length}</button>)}</div>
        {tab === "photos" && (photos.length ? <div className="photo-grid">{photos.slice(0, 60).map((m) => <Thumb key={m.id} mxc={m.mxc!} onClick={() => onViewImage(m.id)} />)}</div> : <p className="muted pad">No photos loaded yet. Scroll up in the page to load more.</p>)}
        {tab === "links" && (links.length ? <ul className="plain">{links.slice(0, 40).map(({ m, u }) => <li key={m.id}><a className="list-btn col" href={u} target="_blank" rel="noreferrer noopener"><span className="clip"><Link2 size={14} /> {u}</span><small>{nameOf(chat, m.sender)} · {new Date(m.ts).toLocaleDateString()}</small></a></li>)}</ul> : <p className="muted pad">No links shared.</p>)}
        {tab === "files" && (files.length ? <ul className="plain">{files.slice(0, 40).map((m) => <li key={m.id}><button className="list-btn col" onClick={() => void download(m)}><span className="clip"><FileText size={14} /> {m.body || previewOf(m)}</span><small>{nameOf(chat, m.sender)}{m.size ? ` · ${humanSize(m.size)}` : ""}</small></button></li>)}</ul> : <p className="muted pad">No files shared.</p>)}
        <SheetItem icon={LogOut} label="Delete page" danger onClick={() => setConfirmLeave(true)} />
        {(!dsk || isGroup(chat)) && <>
        <h4>{dsk ? `${people.length || peopleCount(chat)} people` : `Members${list ? ` (${Object.keys(list).length})` : ""}`}</h4>
        <ul className="plain">{(dsk ? people : Object.entries(list ?? chat.members).sort((a, b) => a[1].localeCompare(b[1]))).map(([id, n]) => <li key={id} className="member"><Avatar name={n} size={34} /><div>{id === user ? `${n} (you)` : n}{!dsk && <small>{id}</small>}</div></li>)}</ul></>}
      </div>
      {muteDlg && <Modal title={`Mute ${name}`} onClose={() => setMuteDlg(false)}><div className="stack">{([["For 1 hour", 3.6e6], ["For 8 hours", 8 * 3.6e6], ["For 1 week", 7 * 864e5], ["Until I turn it back on", undefined]] as [string, number | undefined][]).map(([l, ms]) => <button key={l} className="row-btn" onClick={() => { setMuted(chat.id, true, ms); setMuteDlg(false); }}><b>{l}</b></button>)}</div></Modal>}
      {when && <WhenModal title={when === "snooze" ? "Snooze until" : `Remind me about ${name}`} onPick={(at) => { if (when === "snooze") snooze(chat.id, at); else remind(chat.id, at); setWhen(undefined); }} onClose={() => setWhen(undefined)} />}
      {notifDlg && (
        <Modal title={`Notifications for ${name}`} onClose={() => setNotifDlg(false)}>
          <div className="stack">
            {(() => {
              const p = chatNotifPrefs(chat.id);
              const set = (patch: Partial<ChatNotifPrefs>) => setChatNotif(chat.id, patch);
              return <>
                <Select title="Importance" value={p.level ?? "default"} options={[["default", "Default"], ["priority", "Priority: always gets through"], ["silent", "Silent: shown without sound"]]} onChange={(v) => set({ level: v })} />
                <Select title="Notify me about" value={p.mode ?? "default"} options={[["default", "Use my general settings"], ["all", "Every message"], ["mentions", "Mentions and replies only"], ["none", "Nothing"]]} onChange={(v) => set({ mode: v })} />
                <Select title="Sound" value={p.sound ?? "default"} options={[["default", "Use my general settings"], ["off", "Silent"]]} onChange={(v) => set({ sound: v })} />
                <Select title="Alert sound" value={p.soundId ?? "default"} options={[["default", "Use the app or network sound"], ...SOUNDS]} onChange={(v) => { set({ soundId: v }); if (v !== "default") playSound(v, st.notifSoundVolume); }} />
                <Select title="Message previews" value={p.preview ?? "default"} options={[["default", "Use my general settings"], ["show", "Show message"], ["hide", "Hide message"]]} onChange={(v) => set({ preview: v })} />
                {siblingsOf(chat.id).length > 0 && <p className="muted">These settings, mute and Low priority are shared with {name}'s other chats.</p>}
                <p className="muted">Mute and Low priority still apply: muted pages only notify for mentions, replies and your keywords.</p>
                <div className="row-end"><button className="link" onClick={() => setChatNotif(chat.id, null)}>Reset</button><button className="primary" onClick={() => setNotifDlg(false)}>Done</button></div>
              </>;
            })()}
          </div>
        </Modal>
      )}
      {encDlg && <EnableEncryptionDialog roomId={chat.id} onClose={() => setEncDlg(false)} />}
      {confirmLeave && <Modal title="Delete this page?" onClose={() => setConfirmLeave(false)}>
        <p className="muted">{atSource ? `It will be removed from Pager and deleted on ${networkMeta(chat.network).label} too${isGroup(chat) ? " (you also leave the group)" : ""}. This can't be undone.` : `It will be removed from Pager. The conversation on ${networkMeta(chat.network).label} isn't deleted, and it comes back if someone writes again.`}</p>
        {canSource && <label className="check-row"><input type="checkbox" checked={atSource} onChange={(e) => setAtSource(e.target.checked)} /> Also delete it on {networkMeta(chat.network).label}</label>}
        <div className="row-end"><button className="link" onClick={() => setConfirmLeave(false)}>Cancel</button><button className="primary danger" onClick={() => { leave(chat.id, atSource && canSource); nav("home"); }}>Delete</button></div></Modal>}
    </aside>
  );
}
function Thumb({ mxc, onClick }: { mxc: string; onClick: () => void }) { const s = useMxc(mxc, 200); return <button className="thumb" onClick={onClick}>{s && <img src={s} alt="" />}</button>; }


function EnableEncryptionDialog({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <Modal title="Turn on encryption for this page?" onClose={onClose}>
      <p>From now on, messages in this page are end-to-end encrypted.</p>
      <p className="muted">Messages sent before stay readable on your server, as they were. Encryption can't be turned off again for this page. Make sure you've set up your recovery key first (Settings → Privacy → Encryption).</p>
      {err && <p className="error">{err}</p>}
      <div className="row-end"><button className="link" onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy} onClick={() => { setBusy(true); setErr(""); enableEncryption(roomId).then(onClose).catch((e) => { setErr(e.message); setBusy(false); }); }}>{busy ? "Turning on…" : "Turn on encryption"}</button></div>
    </Modal>
  );
}

/** One person on several networks: tabs to move between their chats, and an offer to join two that look like the same person. */
function LinkedBar({ chat, nav, roomId, merged }: { chat: ChatState; nav: Nav; roomId: string; merged: boolean }) {
  const links = useStore((s) => s.links), chats = useStore((s) => s.chats);
  const [no, setNo] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("pager.linkNo") ?? "[]"); } catch { return []; } });
  const group = groupOf(links, chat.id)?.filter((id) => chats[id]);
  const user = me();
  const offer = useMemo(() => {
    if (isGroup(chat) || (group && group.length > 1)) return undefined;
    const cands = Object.values(chats).filter((c) => !isBotRoom(c, user)).map((c) => ({ id: c.id, name: displayName(c, user), network: c.network, isGroup: isGroup(c) }));
    return suggestLinks(cands, links).find(([a, b]) => (a === chat.id || b === chat.id) && !no.includes([a, b].sort().join("|")));
  }, [chats, links, chat.id, no]); // eslint-disable-line react-hooks/exhaustive-deps
  if (group && group.length > 1) return null; // the header's drop down is the network switcher
  if (group && group.length > 1) return (
    <div className="link-tabs" role="tablist" aria-label="This person on other networks">
      <button role="tab" aria-selected={merged} className={merged ? "on" : ""} onClick={() => setSolo(roomId, false)}><i className="all-dot" />All</button>
      {group.map((id) => <button key={id} role="tab" aria-selected={!merged && id === chat.id} className={!merged && id === chat.id ? "on" : ""} onClick={() => { setSolo(id, true); if (id !== roomId) nav(`chat:${id}`); }}><i style={{ background: networkMeta(chats[id].network).color }} />{networkMeta(chats[id].network).label}{chats[id].unread > 0 && !(id === chat.id && !merged) ? <b>{chats[id].unread}</b> : null}</button>)}
    </div>
  );
  if (!offer) return null;
  const other = chats[offer[0] === chat.id ? offer[1] : offer[0]];
  return (
    <div className="link-offer">
      <span>Is this the same person as {displayName(other, user)} on {networkMeta(other.network).label}? Show them as one chat.</span>
      <button className="link" onClick={() => setLinks(addLink(links, offer[0], offer[1]))}>Show as one</button>
      <button className="link" onClick={() => { const n = [...no, [...offer].sort().join("|")]; setNo(n); try { localStorage.setItem("pager.linkNo", JSON.stringify(n)); } catch { /* ignore */ } }}>Not the same</button>
    </div>
  );
}

function LinkControls({ chat }: { chat: ChatState }) {
  const links = useStore((s) => s.links), chats = useStore((s) => s.chats);
  const [open, setOpen] = useState(false);
  const user = me();
  const group = groupOf(links, chat.id);
  const options = Object.values(chats).filter((c) => c.id !== chat.id && !isGroup(c) && !isBotRoom(c, user) && c.network !== "matrix" && !(group && group.includes(c.id)))
    .sort((a, b) => Number(displayName(b, user).toLowerCase() === displayName(chat, user).toLowerCase()) - Number(displayName(a, user).toLowerCase() === displayName(chat, user).toLowerCase()) || displayName(a, user).localeCompare(displayName(b, user)));
  return (
    <div className="pad">
      {group && group.length > 1 ? <button className="link" onClick={() => setLinks(unlink(links, chat.id))}>Stop showing with other networks</button>
        : <button className="link" onClick={() => setOpen(true)}>Show with the same person on another network…</button>}
      {open && <Modal title="Same person, another network" onClose={() => setOpen(false)}>
        <p className="muted">Pick their chat on another network. Both show as one in your list, and a tab at the top of the chat switches between them.</p>
        <div className="link-pick">{options.slice(0, 80).map((c) => <button key={c.id} className="link" onClick={() => { setLinks(addLink(links, chat.id, c.id)); setOpen(false); }}>{displayName(c, user)} · {networkMeta(c.network).label}</button>)}</div>
      </Modal>}
    </div>
  );
}

/** Desktop header: the picture(s), the name with a small arrow that opens the network switcher, and just "Encrypted" underneath. */
/** An ordinary phone call to this person, on a device that can dial and when their number is known. */
function CallButton({ chats }: { chats: ChatState[] }) {
  const [open, setOpen] = useState(false);
  const canDial = !window.pagerDesktop && /Android|iPhone|iPad/i.test(navigator.userAgent);
  // From every chat of this person (a merged page has several), and with the contacts as they are now: which of them is open must not decide whether the button shows.
  const opts = callOptionsFor(chats.map((c) => ({ ...c, isGroup: isGroup(c) })), me(), ownContacts(), canDial);
  if (!opts.length) return null;
  const launch = (o: CallOption) => { setOpen(false); window.location.href = o.url; };
  return (
    <div className="menu-wrap">
      <IconButton icon={Phone} label="Call" onClick={() => (opts.length === 1 ? launch(opts[0]) : setOpen(!open))} active={open} />
      {open && <div className="menu" onMouseLeave={() => setOpen(false)}>{opts.map((o) => <button key={o.id} onClick={() => launch(o)}><Phone size={18} />{o.label}</button>)}</div>}
    </div>
  );
}

function DesktopHead({ chat, name, st, nav, roomId, merged }: { chat: ChatState; name: string; st: AppSettings; nav: Nav; roomId: string; merged: boolean }) {
  const links = useStore((s) => s.links), chats = useStore((s) => s.chats);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Record<string, string>>();
  const user = me();
  const group = isGroup(chat);
  useEffect(() => { if (group) void members(chat.id).then(setList); }, [chat.id, group]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".nav-drop, .head-id")) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const people = useMemo(() => realPeople(list ?? chat.members), [list, chat.members]);
  const faces = useMemo(() => groupFaces({ ...chat, members: list ?? chat.members }, user), [chat, list, user]);
  const count = people.length || peopleCount(chat);
  const nets = (groupOf(links, roomId) ?? [roomId]).filter((id) => chats[id]);
  return (
    <div className="head-wrap">
      <button className="head-id" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        {st.showAvatars && (group && !chat.avatarMxc && faces.length > 1 ? <GroupAvatar faces={faces} size={42} /> : <Avatar name={name} mxc={chat.avatarMxc} size={40} />)}
        <div>
          <div className="chat-title">{name}<ChevronDown size={15} className="chev" /></div>
          <div className="chat-sub">{group ? `${count} people` : ""}{group && chat.encrypted ? " · " : ""}{chat.encrypted ? <span className="enc-badge" title="End-to-end encrypted"><Lock size={11} /> Encrypted</span> : null}</div>
        </div>
      </button>
      {open && (
        <div className="nav-drop" role="menu">
          <small>{nets.length > 1 ? "Show" : "Network"}</small>
          {nets.length > 1 && <button role="menuitem" onClick={() => { setOpen(false); setSolo(roomId, false); }}><i className="all-dot" />All<span className="sub">{nets.length} chats together</span>{merged ? <Check size={15} className="tick" /> : null}</button>}
          {nets.map((id) => { const c = chats[id], m = networkMeta(c.network), here = nets.length > 1 ? !merged && id === chat.id : id === chat.id; return (
            <button key={id} role="menuitem" onClick={() => { setOpen(false); if (nets.length > 1) { setSolo(id, true); if (id !== roomId) nav(`chat:${id}`); } else if (id !== chat.id) nav(`chat:${id}`); }}><i style={{ background: m.color }} />{m.label}{here ? <Check size={15} className="tick" /> : c.unread > 0 ? <b>{c.unread}</b> : null}</button>
          ); })}
        </div>
      )}
    </div>
  );
}

/** Desktop: a name only you see for this chat. The chat keeps its real name for everyone else. */
function RenameForMe({ chat, name }: { chat: ChatState; name: string }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(name);
  const custom = aliasOf(chat.id);
  const done = (save: boolean) => { if (save) setAlias(chat.id, v); setEditing(false); };
  if (editing) return <div className="rename-me"><input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); }} onBlur={() => done(true)} aria-label="Name for you" /></div>;
  return <div className="rename-me"><button className="link" onClick={() => { setV(name); setEditing(true); }}>Rename for me</button>{custom && <button className="link" onClick={() => setAlias(chat.id, "")}>Use the real name</button>}<small className="muted">Only you see this name.</small></div>;
}

/** Merged view: which network your next message goes out on. It follows the latest message unless you pick one. */
function ViaPick({ ids, current, onPick }: { ids: string[]; current: string; onPick: (id: string) => void }) {
  const chats = useStore((s) => s.chats);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!open) return; const away = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".via")) setOpen(false); }; document.addEventListener("mousedown", away); return () => document.removeEventListener("mousedown", away); }, [open]);
  const m = networkMeta(chats[current]?.network ?? "matrix");
  return (
    <div className="via">
      <button onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>Sending on <i style={{ background: m.color }} />{m.label}<ChevronDown size={13} /></button>
      {open && <div className="via-menu" role="menu">{ids.map((id) => { const n = networkMeta(chats[id].network); return <button key={id} role="menuitem" onClick={() => { onPick(id); setOpen(false); }}><i style={{ background: n.color }} />{n.label}{id === current ? <Check size={14} className="tick" /> : null}</button>; })}</div>}
    </div>
  );
}
