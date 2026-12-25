import { useEffect, useRef, useState } from "react";
import { Bell, EyeOff, BarChart3, ContactRound, File as FileIcon, Image as ImageIcon, MapPin, Plus, Smile, Sticker as StickerIcon, X, Camera, MessageSquareQuote } from "lucide-react";
import { ATTENTION_KINDS, AttentionKind } from "../core/attention";
import { Gif, searchGifs, sourcesWithKeys } from "../core/gifs";
import { Sticker } from "../core/types";
import { addStickers, stickerPacks, toggleFavoriteGif, useStore } from "../core/store";
import { updateSettings, useSettings } from "../core/settings";
import { savedReplies } from "../core/format";
import { EmptyState, Modal, useMxc } from "./common";

export type AttachKind = "viewonce" | "photos" | "camera" | "gif" | "stickers" | "emoji" | "file" | "poll" | "contact" | "location" | "attention" | "saved";

const ITEMS: [AttachKind, string, React.ComponentType<{ size?: number; color?: string }> | "gif", string][] = [
  ["photos", "Photos", ImageIcon, "#3b82f6"], ["camera", "Camera", Camera, "#6b7280"], ["gif", "GIF", "gif", "#ec4899"],
  ["stickers", "Stickers", StickerIcon, "#f59e0b"], ["emoji", "Emoji", Smile, "#eab308"], ["file", "File", FileIcon, "#14b8a6"],
  ["viewonce", "View once", EyeOff, "#475569"], ["poll", "Poll", BarChart3, "#8b5cf6"], ["contact", "Contact", ContactRound, "#0ea5e9"], ["location", "Location", MapPin, "#ef4444"], ["attention", "Get attention", Bell, "#f43f5e"], ["saved", "Saved replies", MessageSquareQuote, "#0d9488"],
];

/** The + menu: a grid of everything you can add to a message. */
export function AttachMenu({ onPick, onClose, canViewOnce }: { onPick: (k: AttachKind) => void; onClose: () => void; canViewOnce?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const click = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".attach-pop, .plus")) onClose(); };
    window.addEventListener("keydown", key); window.addEventListener("mousedown", click);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("mousedown", click); };
  }, [onClose]);
  const hasCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices;
  return (
    <div className="attach-pop">
      {ITEMS.filter(([k]) => (k !== "camera" || hasCamera) && (k !== "viewonce" || canViewOnce)).map(([k, label, Icon, color]) => (
        <button type="button" key={k} onClick={() => onPick(k)}>
          <span style={{ background: color }}>{Icon === "gif" ? <b>GIF</b> : <Icon size={22} color="#fff" />}</span>{label}
        </button>
      ))}
    </div>
  );
}

export function GifModal({ onPick, onSettings, onClose }: { onPick: (g: Gif) => void; onSettings: () => void; onClose: () => void }) {
  const st = useSettings();
  const favorites = useStore((s) => s.favoriteGifs);
  const sources = sourcesWithKeys(st.gifKeys);
  const [tab, setTab] = useState<string>(favorites.length || !sources.length ? "favorites" : sources[0].id);
  const [q, setQ] = useState("");
  const [gifs, setGifs] = useState<Gif[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // You can pick several: each one goes into the message box and the picker stays open until you press Done.
  const [picked, setPicked] = useState<string[]>([]);
  const source = sources.find((x) => x.id === tab);
  const key = source ? (st.gifKeys[source.keyOf] ?? "") : "";
  useEffect(() => {
    if (!source) return;
    let live = true; setBusy(true); setErr("");
    const t = setTimeout(() => searchGifs(source, key, q.trim()).then((r) => live && setGifs(r)).catch((e) => live && (setErr(e.message), setGifs([]))).finally(() => live && setBusy(false)), q ? 350 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, tab, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (g: Gif) => { onPick(g); setPicked((p) => [...p, g.url]); };
  const grid = (list: Gif[]) => (
    <div className="gif-grid">{list.map((g) => {
      const n = picked.filter((u) => u === g.url).length;
      return (
        <div key={g.id + g.url} className="gif-cell" style={{ aspectRatio: g.w && g.h ? String(Math.min(2, Math.max(0.6, g.w / g.h))) : "1.4" }}>
          <button onClick={() => pick(g)}><img src={g.previewUrl} alt={g.title} loading="lazy" /></button>
          {n > 0 && <span className="gif-added">✓{n > 1 ? ` ${n}` : ""}</span>}
          <button className="gif-star" title={favorites.some((x) => x.url === g.url) ? "Remove from favorites" : "Add to favorites"} onClick={() => toggleFavoriteGif(g)}>{favorites.some((x) => x.url === g.url) ? "★" : "☆"}</button>
        </div>
      );
    })}</div>
  );
  return (
    <Modal title="GIFs" onClose={onClose} wide>
      <div className="tabs pad">
        <button className={"tab" + (tab === "favorites" ? " on" : "")} onClick={() => setTab("favorites")}>Favorites{favorites.length ? ` (${favorites.length})` : ""}</button>
        {sources.map((x) => <button key={x.id} className={"tab" + (tab === x.id ? " on" : "")} onClick={() => { setTab(x.id); setGifs([]); }}>{x.name}</button>)}
      </div>
      {tab === "favorites" ? (
        favorites.length ? grid(favorites) : <EmptyState icon={ImageIcon} title="No favorite GIFs yet" body="Search for a GIF and tap ☆ to keep it here. Your favorites follow your account to every device." />
      ) : !source ? (
        <EmptyState icon={ImageIcon} title="Set up GIF search" body="Add a free GIPHY or KLIPY API key in Settings → Stickers & GIFs. Pager doesn't ship a shared key. (Tenor shut down in June 2026.)">
          <button className="primary" onClick={onSettings}>Open settings</button>
        </EmptyState>
      ) : (
        <>
          <div className="pill-search"><input autoFocus placeholder={`Search ${source.name}`} value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {err && <div className="error pad">{err} <button className="link" onClick={onSettings}>Open settings</button></div>}
          {busy && !gifs.length && <p className="muted pad">Loading…</p>}
          {!busy && !err && !gifs.length && <p className="muted pad">Nothing found{q ? ` for “${q}”` : ""}.</p>}
          {grid(gifs)}
          {source.keyOf === "klipy" && <p className="fine pad">Powered by KLIPY</p>}
        </>
      )}
      {picked.length > 0 && <div className="row-end"><span className="muted">{picked.length} added to your message</span><button className="primary" onClick={onClose}>Done</button></div>}
    </Modal>
  );
}

function StickerThumb({ s, onPick }: { s: Sticker; onPick: () => void }) {
  const src = useMxc(s.url, 256);
  return <button className="sticker-cell" onClick={onPick} title={s.body}>{src && <img src={src} alt={s.body} />}</button>;
}

export function StickerModal({ roomId, onPick, onClose }: { roomId: string; onPick: (s: Sticker) => void; onClose: () => void }) {
  useStore((s) => s.userStickers); useStore((s) => s.chats[roomId]?.stickerPacks);
  const packs = stickerPacks(roomId);
  const [tab, setTab] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const add = () => file.current?.click();
  return (
    <Modal title="Stickers" onClose={onClose} wide>
      <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) void addStickers(Array.from(e.target.files)); e.target.value = ""; }} />
      {!packs.length ? (
        <EmptyState icon={StickerIcon} title="No stickers yet" body="Add images from your computer and they become stickers you can send in any page."><button className="primary" onClick={add}>Add stickers</button></EmptyState>
      ) : (
        <>
          <div className="tabs flat">{packs.map((p, i) => <button key={p.key + i} className={"tab" + (tab === i ? " on" : "")} onClick={() => setTab(i)}>{p.name}</button>)}<button className="icon sm" onClick={add} title="Add stickers" aria-label="Add stickers"><Plus size={18} /></button></div>
          <div className="sticker-grid">{(packs[tab] ?? packs[0]).stickers.map((s) => <StickerThumb key={s.shortcode + s.url} s={s} onPick={() => onPick(s)} />)}</div>
        </>
      )}
    </Modal>
  );
}

export function PollModal({ onCreate, onClose }: { onCreate: (q: string, answers: string[], max: number, disclosed: boolean) => void; onClose: () => void }) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [multiple, setMultiple] = useState(false);
  const [hidden, setHidden] = useState(false);
  const answers = options.map((o) => o.trim()).filter(Boolean);
  return (
    <Modal title="Create poll" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onCreate(question.trim(), answers, multiple ? answers.length : 1, !hidden); }}>
        <label>Question<input autoFocus value={question} onChange={(e) => setQuestion(e.target.value)} /></label>
        {options.map((o, i) => (
          <div className="inline-form" key={i}>
            <input placeholder={`Option ${i + 1}`} value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
            {options.length > 2 && <button type="button" className="icon" onClick={() => setOptions(options.filter((_, j) => j !== i))} aria-label="Remove option"><X size={18} /></button>}
          </div>
        ))}
        {options.length < 10 && <button type="button" className="link" onClick={() => setOptions([...options, ""])}><Plus size={14} /> Add option</button>}
        <label className="toggle"><span>Allow multiple answers</span><input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} /></label>
        <label className="toggle"><span>Hide results until the poll ends</span><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /></label>
        <button className="primary" disabled={!question.trim() || answers.length < 2}>Send poll</button>
        <p className="fine">Polls work in Matrix and on networks whose bridge supports them (WhatsApp does).</p>
      </form>
    </Modal>
  );
}

export function ContactModal({ onSend, onClose }: { onSend: (name: string, phone: string) => void; onClose: () => void }) {
  const [name, setName] = useState(""), [phone, setPhone] = useState("");
  return (
    <Modal title="Share a contact" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onSend(name.trim(), phone.trim()); }}>
        <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Phone number<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 555 010 4242" /></label>
        <button className="primary" disabled={!name.trim() || !phone.trim()}>Send contact card</button>
        <p className="fine">Sent as a vCard file the other person can save.</p>
      </form>
    </Modal>
  );
}

/** Pick how to get their attention. Only Pager apps ring or shake; other apps just show the words. */
export function AttentionModal({ onSend, onPicture, onClose }: { onSend: (k: AttentionKind) => void; onPicture: () => void; onClose: () => void }) {
  return (
    <Modal title="Get their attention" onClose={onClose}>
      <div className="attn-picks">
        {ATTENTION_KINDS.map((k) => (
          <button key={k.kind} onClick={() => (k.kind === "image" ? onPicture() : onSend(k.kind))}><b>{k.label}</b><small>{k.hint}</small></button>
        ))}
      </div>
      <p className="hint">Rings and nudges only alert people using Pager; on other apps they just see a short message. This is an alert, not a real voice or video call.</p>
    </Modal>
  );
}

/** Your own ready-made answers: pick one to put it in the message box, or edit the list (one per line). */
export function SavedRepliesModal({ onPick, onClose }: { onPick: (text: string) => void; onClose: () => void }) {
  const st = useSettings();
  const list = savedReplies(st.quickReplies);
  const [edit, setEdit] = useState<string>();
  return (
    <Modal title="Saved replies" onClose={onClose}>
      {edit === undefined ? (
        <div className="stack">
          {list.map((r) => <button key={r} className="row-btn" onClick={() => onPick(r)}>{r}</button>)}
          {!list.length && <p className="muted">No saved replies yet.</p>}
          <button className="link" onClick={() => setEdit(list.join("\n"))}>Edit list</button>
        </div>
      ) : (
        <div className="stack">
          <label>One reply per line<textarea rows={8} autoFocus value={edit} onChange={(e) => setEdit(e.target.value)} /></label>
          <div className="row-end"><button className="link" onClick={() => setEdit(undefined)}>Cancel</button>
            <button className="primary" onClick={() => { updateSettings({ quickReplies: savedReplies(edit).join("|") }); setEdit(undefined); }}>Save</button></div>
        </div>
      )}
    </Modal>
  );
}
