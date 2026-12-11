/** The room a picture takes once shown (see .media in styles.css: at most 320 wide and 380 tall), so the box held for it is the same size. Unknown size: a 4 to 3 guess. */
export function fitBox(w: number | undefined, h: number | undefined, maxW = 320): { w: number; h: number } {
  if (!w || !h) return { w: 270, h: 203 };
  const k = Math.min(1, maxW / w, 380 / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * The real size of pictures already shown, by address. The size a message states is often missing (some bridges leave it out, so the box is a 4 to 3 guess) or
 * wrong (a phone photo turned on its side). Either way the box changed size the moment the picture loaded, and the list moved under you by 50 to 300 px, again
 * every time the chat was opened. Once a picture has been seen, its box is right from the start. Kept between runs, the newest 4000.
 */
const SIZES_KEY = "pager.mediaSizes";
const SIZES_MAX = 4000;
let sizes: Map<string, [number, number]> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function sizeMap(): Map<string, [number, number]> {
  if (sizes) return sizes;
  sizes = new Map();
  try { const raw = globalThis.localStorage?.getItem(SIZES_KEY); if (raw) for (const [k, w, h] of JSON.parse(raw) as [string, number, number][]) sizes.set(k, [w, h]); } catch { /* none kept, or unreadable */ }
  return sizes;
}
export function knownSize(key: string | undefined): [number, number] | undefined { return key ? sizeMap().get(key) : undefined; }
export function noteSize(key: string | undefined, w: number, h: number): void {
  if (!key || !(w > 0) || !(h > 0)) return;
  const m = sizeMap(), old = m.get(key);
  if (old && old[0] === w && old[1] === h) return;
  m.delete(key); m.set(key, [w, h]);
  while (m.size > SIZES_MAX) m.delete(m.keys().next().value as string);
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { globalThis.localStorage?.setItem(SIZES_KEY, JSON.stringify([...m].map(([k, [a, b]]) => [k, a, b]))); } catch { /* storage full: kept for this run only */ }
  }, 2000);
}
/** The box for a picture: its real size if it has been shown before, else the size the message states. */
export function pictureBox(key: string | undefined, w: number | undefined, h: number | undefined, maxW = 320): { w: number; h: number } {
  const k = knownSize(key);
  return k ? fitBox(k[0], k[1], maxW) : fitBox(w, h, maxW);
}
