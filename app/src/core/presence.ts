/**
 * Whether you are really at the app: the window is in front and you have clicked, touched or typed in it since it came to the front.
 * A window that is only open behind another one doesn't count, so what arrives meanwhile stays unread and still raises a notification.
 */
let lastInput = 0, windowActive = true, lastUsed = Date.now();
/** How long ago the app was last used (a click, key, touch or scroll in it), whether or not its window is in front right now. Unlike the rest of this file it is not cleared when the window loses focus. */
export const usedAgoMs = (): number => Date.now() - lastUsed;
const IDLE_MS = 120_000;
/** Real use of the window within the last two minutes, while it is in front. Sitting open behind another window never counts. */
export const attended = (): boolean => windowActive && Date.now() - lastInput < IDLE_MS && document.hasFocus() && document.visibilityState === "visible";
const listeners = new Set<() => void>();

/** How long without a click, key or scroll before the decorative animations rest. */
export const REST_MS = 30_000;
/**
 * Whether the decorative animations (the mascot) should rest. They run only while the window is in front, visible and used in the last half minute. With the graphics chip off (the
 * desktop app's default) every frame of an endless animation is drawn by the processor: it kept the app at 10-17% with nothing happening, also minimised and in the tray (where the page
 * still reports itself as visible, so the page's own "visible" answer cannot be used: the shell's word that the window is away is).
 */
export const shouldRest = (o: { active: boolean; focused: boolean; visible: boolean; idleMs: number }): boolean => !(o.active && o.focused && o.visible && o.idleMs < REST_MS);
let lastActivity = Date.now(), restTimer: number | undefined, lastApply = 0;
function applyRest() {
  lastApply = Date.now();
  const idleMs = lastApply - lastActivity;
  const rest = shouldRest({ active: windowActive, focused: document.hasFocus(), visible: document.visibilityState === "visible", idleMs });
  document.documentElement.toggleAttribute("data-still", rest);
  window.clearTimeout(restTimer);
  if (!rest) restTimer = window.setTimeout(applyRest, REST_MS - idleMs + 100);       // the moment half a minute without use is up
}
/** Runs when you come back to the app (a click or key press after being away). */
export const onAttended = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export function installPresence() {
  const touch = () => {
    lastUsed = Date.now(); lastActivity = lastUsed;
    if (document.documentElement.hasAttribute("data-still") || lastUsed - lastApply > 1000) applyRest();
    if (!document.hasFocus()) return;
    const was = attended(); lastInput = Date.now();
    if (!was && attended()) listeners.forEach((f) => f());
  };
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel"]) window.addEventListener(ev, touch, { capture: true, passive: true });
  const away = () => { lastInput = 0; };
  window.pagerDesktop?.onWindowActive?.((on) => { windowActive = on; if (on) lastActivity = Date.now(); applyRest(); if (!on) away(); else window.dispatchEvent(new Event("pager:wake")); });
  document.addEventListener("visibilitychange", () => { applyRest(); if (document.visibilityState === "visible") window.dispatchEvent(new Event("pager:wake")); });
  window.addEventListener("blur", () => { applyRest(); away(); });
  window.addEventListener("focus", () => { lastActivity = Date.now(); applyRest(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "visible") away(); });
  applyRest();
}
