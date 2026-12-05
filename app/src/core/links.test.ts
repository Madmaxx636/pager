import { describe, expect, it } from "vitest";
import { addLink, buildMerged, groupOf, linkKey, mergeSummaries, pageRooms, suggestLinks, unlink } from "./links";
import type { ChatSummary } from "./types";

const sum = (id: string, network: string, ts: number, unread = 0, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id, name: "Sam", network, preview: "hi", ts, unread, markedUnread: false, pinned: false, archived: false, muted: false, isGroup: false,
  lowPriority: false, labels: [], pinOrder: 0, unanswered: false, lastFromMe: false, typing: false, ...extra,
});

describe("one person on two networks", () => {
  it("knows the same person by phone number or by name", () => {
    expect(linkKey("+1 (555) 010-2030")).toBe(linkKey("5550102030"));
    expect(linkKey("Sam  Lee (WA)")).toBe(linkKey("sam lee"));
    expect(linkKey("")).toBe("");
  });
  it("a merged page is all of its chats, so letting go of old messages treats them all as the page on screen", () => {
    const l = addLink([], "a", "b");
    expect(pageRooms(l, [], "a").sort()).toEqual(["a", "b"]);
    expect(pageRooms(l, ["a"], "a")).toEqual(["a"]);      // shown on its own
    expect(pageRooms(l, [], "z")).toEqual(["z"]);          // not merged with anything
  });
  it("joins and splits groups", () => {
    let l = addLink([], "a", "b"); l = addLink(l, "b", "c");
    expect(groupOf(l, "a")?.sort()).toEqual(["a", "b", "c"]);
    expect(l).toHaveLength(1);
    expect(groupOf(unlink(l, "c"), "a")?.sort()).toEqual(["a", "b"]);
    expect(unlink(addLink([], "a", "b"), "a")).toEqual([]);
  });
  it("suggests only one-to-one chats on different networks", () => {
    const chats = [
      { id: "s", name: "Sam", network: "signal", isGroup: false }, { id: "g", name: "sam", network: "gmessages", isGroup: false },
      { id: "s2", name: "Sam", network: "signal", isGroup: false }, { id: "grp", name: "Sam", network: "gmessages", isGroup: true },
    ];
    const got = suggestLinks(chats, []).map((p) => p.join("+")).sort();
    expect(got).toEqual(["g+s2", "s+g"].sort());
    expect(suggestLinks(chats, [["s", "g"]]).map((p) => p.join("+"))).toEqual(["g+s2"]);
  });
  it("shows one row: the newest chat, with unread added up", () => {
    const rows = mergeSummaries([sum("a", "signal", 100, 2), sum("x", "whatsapp", 90), sum("b", "gmessages", 200, 3, { pinned: true })], [["a", "b"]]);
    expect(rows.map((r) => r.id)).toEqual(["b", "x"]);
    expect(rows[0]).toMatchObject({ unread: 5, pinned: true });
    expect(rows[0].linked?.map((l) => l.network).sort()).toEqual(["gmessages", "signal"]);
  });
  it("keeps the merged row where the pinned chat is pinned, even when the other chat spoke last", () => {
    // "b" spoke last but is not pinned; "a" is pinned at place 3. The row must sit at place 3, or moving pins would seem to do nothing.
    const rows = mergeSummaries([sum("a", "signal", 100, 0, { pinned: true, pinOrder: 3 }), sum("b", "gmessages", 200, 0, { pinOrder: Number.MAX_VALUE })], [["a", "b"]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "b", pinned: true, pinOrder: 3 });
  });
  it("takes the earliest place when both chats of a group are pinned", () => {
    const rows = mergeSummaries([sum("a", "signal", 100, 0, { pinned: true, pinOrder: 5 }), sum("b", "gmessages", 200, 0, { pinned: true, pinOrder: 2 })], [["a", "b"]]);
    expect(rows[0].pinOrder).toBe(2);
  });
  it("leaves a group alone when only one of its chats is on screen", () => {
    const rows = mergeSummaries([sum("a", "signal", 100)], [["a", "b"]]);
    expect(rows).toHaveLength(1); expect(rows[0].linked).toBeUndefined();
  });
});

import { emptyChat, type Msg } from "./types";
describe("one chat made of several", () => {
  const msg = (id: string, ts: number, extra: Partial<Msg> = {}): Msg => ({ id, sender: "@a:x", ts, type: "m.text", body: id, status: 0, mentions: [], ...extra } as Msg);
  const mk = (id: string, network: string, msgs: Msg[], unread = 0) => ({ ...emptyChat(id), network, messages: msgs, unread });
  it("puts every message in time order, remembers where each belongs, and adds up what is unread", () => {
    const chats = { s: mk("s", "signal", [msg("1", 10), msg("3", 30)], 1), g: { ...mk("g", "gmessages", [msg("2", 20), msg("3", 30)], 2), reachedStart: true } };
    const m = buildMerged(chats, [["s", "g"]], "s")!;
    expect(m.messages.map((x) => x.id)).toEqual(["1", "2", "3"]);
    expect(m.messages.map((x) => x.room)).toEqual(["s", "g", "s"]);
    expect(m.unread).toBe(3); expect(m.id).toBe("s");
  });
  it("shows only the stretch every chat has loaded, so no half of the conversation looks missing", () => {
    // Signal is loaded back to 10, Google Messages only back to 40: before 40 the Google Messages side is not known yet.
    const chats = { s: mk("s", "signal", [msg("s10", 10), msg("s20", 20), msg("s50", 50)]), g: mk("g", "gmessages", [msg("g40", 40), msg("g60", 60)]) };
    expect(buildMerged(chats, [["s", "g"]], "s")!.messages.map((x) => x.id)).toEqual(["g40", "s50", "g60"]);
    // Once Google Messages has reached its first message, everything of Signal shows.
    const done = { ...chats, g: { ...chats.g, reachedStart: true } };
    expect(buildMerged(done, [["s", "g"]], "s")!.messages.map((x) => x.id)).toEqual(["s10", "s20", "g40", "s50", "g60"]);
    // A chat with nothing loaded yet holds nothing back.
    expect(buildMerged({ ...chats, g: mk("g", "gmessages", []) }, [["s", "g"]], "s")!.messages).toHaveLength(3);
  });
  it("has nothing to merge for a chat on its own", () => {
    expect(buildMerged({ s: mk("s", "signal", []) }, [], "s")).toBeUndefined();
    expect(buildMerged({ s: mk("s", "signal", []) }, [["s", "g"]], "s")).toBeUndefined();
  });
});

import { contactIndex } from "./links";
describe("the same contact on several numbers", () => {
  const c = (id: string, name: string, network = "whatsapp", isGroup = false) => ({ id, name, network, isGroup });
  it("finds a contact's other chats by name, on the same or another network", () => {
    const idx = contactIndex([c("a", "Sam Lee"), c("b", "sam lee", "signal"), c("c", "Sam Lee (WA)", "whatsapp"), c("d", "Pat")], []);
    expect([...(idx.get("a") ?? [])].sort()).toEqual(["b", "c"]);
    expect(idx.get("d")).toBeUndefined();
  });
  it("finds them by phone number too", () => {
    const idx = contactIndex([c("a", "+1 (555) 010-2030"), c("b", "5550102030", "signal")], []);
    expect(idx.get("a")).toEqual(["b"]);
  });
  it("includes the chats it is merged with, whatever their names", () => {
    const idx = contactIndex([c("a", "Sam"), c("b", "Samantha Lee", "signal")], [["a", "b"]]);
    expect(idx.get("a")).toEqual(["b"]); expect(idx.get("b")).toEqual(["a"]);
  });
  it("a merged chat also brings the same-name chats of the one it is merged with", () => {
    const idx = contactIndex([c("a", "Sam"), c("b", "Samantha", "signal"), c("x", "Samantha", "whatsapp")], [["a", "b"]]);
    expect([...(idx.get("a") ?? [])].sort()).toEqual(["b", "x"]);
  });
  it("never joins groups, Matrix chats or different people", () => {
    const idx = contactIndex([c("g1", "Family", "whatsapp", true), c("g2", "Family", "signal", true), c("m1", "Sam", "matrix"), c("m2", "Sam", "matrix"), c("a", "Sam"), c("b", "Pat", "signal")], []);
    expect(idx.size).toBe(0);
  });
});
