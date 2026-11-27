import { describe, expect, it } from "vitest";
import { planCacheWrite, savedForm } from "./cacheplan";
import { STATUS_SENDING, STATUS_SENT, emptyChat, type ChatState, type Msg } from "./types";

const msg = (id: string, status = STATUS_SENT): Msg => ({ id, sender: "@a:x", ts: 1, type: "m.text", body: id, status, mentions: [] });
const chat = (id: string, n = 3): ChatState => ({ ...emptyChat(id), messages: Array.from({ length: n }, (_, i) => msg(`${id}-${i}`)) });
const cut = (c: ChatState, keep: number): ChatState => ({ ...c, messages: c.messages.slice(-keep) });

describe("what a save writes", () => {
  it("writes everything the first time (and again after the records were cleared)", () => {
    const now = { a: chat("a"), b: chat("b") };
    const plan = planCacheWrite(now, new Map(), new Set(), 100, cut);
    expect(plan.changed.map(([id]) => id)).toEqual(["a", "b"]);
    expect(plan.removed).toEqual([]); expect(plan.ids).toEqual(["a", "b"]);
  });
  it("writes only the chats that were replaced since the last save", () => {
    const a = chat("a"), b = chat("b"), c = chat("c");
    const saved = new Map([["a", a], ["b", b], ["c", c]]), stored = new Set(["a", "b", "c"]);
    const b2 = { ...b, unread: 4 };                                            // a new message arrived in b: the reducer made a new object for it
    const plan = planCacheWrite({ a, b: b2, c }, saved, stored, 100, cut);
    expect(plan.changed.map(([id]) => id)).toEqual(["b"]);
    expect(plan.removed).toEqual([]);
  });
  it("writes nothing when nothing changed", () => {
    const a = chat("a");
    const plan = planCacheWrite({ a }, new Map([["a", a]]), new Set(["a"]), 100, cut);
    expect(plan.changed).toEqual([]);
  });
  it("removes the records of chats that are gone", () => {
    const a = chat("a"), b = chat("b");
    const plan = planCacheWrite({ a }, new Map([["a", a], ["b", b]]), new Set(["a", "b"]), 100, cut);
    expect(plan.removed).toEqual(["b"]); expect(plan.ids).toEqual(["a"]);
  });
  it("writes a chat that is known but has no record yet", () => {
    const a = chat("a");
    expect(planCacheWrite({ a }, new Map([["a", a]]), new Set(), 100, cut).changed.map(([id]) => id)).toEqual(["a"]);
  });
});

describe("the form a chat is saved in", () => {
  it("leaves out messages still being sent and anyone typing", () => {
    const c = { ...chat("a", 2), typing: ["@b:x"] }; c.messages.push(msg("pending", STATUS_SENDING));
    const out = savedForm(c, 100, cut);
    expect(out.messages.map((m) => m.id)).toEqual(["a-0", "a-1"]); expect(out.typing).toEqual([]);
  });
  it("cuts a long chat to its newest messages", () => {
    expect(savedForm(chat("a", 10), 4, cut).messages.map((m) => m.id)).toEqual(["a-6", "a-7", "a-8", "a-9"]);
  });
});
