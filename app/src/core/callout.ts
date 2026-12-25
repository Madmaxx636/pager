import type { ChatState } from "./types";
import { isPhone, stripTag } from "./names";

/** A way to start a call with this person: the phone's own dialler. */
export type CallOption = { id: string; label: string; url: string };

/** A bridge puts the number of a person in the id it gives them: @whatsapp_15551234567:server. (Signal and others use ids that hold no number.) */
const GHOST_NUMBER = /^@(?:whatsapp|gmessages|gvoice|googlevoice|sms)_\+?(\d{7,15})(?::|$)/;

/** "+1 (555) 123-4567" -> "+15551234567". A number written without a country code and shorter than 11 digits is kept as it is (a dialler can use it, WhatsApp and Signal cannot). */
export function normalizeNumber(raw: string): string {
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return raw.trim().startsWith("+") || digits.length >= 11 ? "+" + digits : digits;
}

type Who = Pick<ChatState, "name" | "heroes" | "joined" | "network">;
const others = (c: Who, me: string) => [...new Set([...c.heroes, ...c.joined])].filter((u) => u !== me);

/**
 * The other person's number(s) in a one-to-one chat, as far as Pager can tell: from their bridge id; else the chat's name when it is a bare number; else every
 * number your own contacts list for a person with that name (a contact can have two).
 */
export function numbersFor(c: Who, me: string, contacts: [string, string][] = []): string[] {
  for (const u of others(c, me)) { const m = GHOST_NUMBER.exec(u); if (m) return ["+" + m[1]]; }
  const name = stripTag(c.name).trim();
  if (isPhone(name)) return [normalizeNumber(name)].filter(Boolean);
  const seen = new Set<string>(), out: string[] = [];
  for (const [num, n] of contacts) {
    if (n.trim().toLowerCase() !== name.toLowerCase()) continue;
    const v = normalizeNumber(num), key = v.replace(/\D/g, "").slice(-10);
    if (v && !seen.has(key)) { seen.add(key); out.push(v); }
  }
  return out;
}
/**
 * The calls Pager can offer for a one-to-one chat: an ordinary phone call, on a device that can dial. Bridges carry messages, not calls, so Pager cannot place
 * a WhatsApp, Signal or Messenger call, and the links that only opened those apps are gone.
 */
export function callOptions(c: Who & { isGroup?: boolean }, me: string, contacts: [string, string][], canDial: boolean): CallOption[] {
  if (!canDial || c.isGroup || c.network === "matrix") return [];
  return numbersFor(c, me, contacts).map((n) => ({ id: `phone-${n}`, label: `Call ${n}`, url: `tel:${n}` }));
}

/** One list for a person who has several chats (a merged page): what each of them offers, without repeats. */
export function callOptionsFor(chats: (Who & { isGroup?: boolean })[], me: string, contacts: [string, string][], canDial: boolean): CallOption[] {
  const seen = new Set<string>();
  return chats.flatMap((c) => callOptions(c, me, contacts, canDial)).filter((o) => !seen.has(o.url) && !!seen.add(o.url));
}
