import { describe, expect, it } from "vitest";
import { rememberSaved, saveName, wantsSaving } from "./autosave-rules";
import type { Msg } from "./types";

const m = (o: Partial<Msg>) => ({ id: "$abc123def", sender: "@bob:x", ts: 1000, type: "m.image", body: "photo.png", mxc: "mxc://x/y", mime: "image/png", status: 0, ...o }) as Msg;

describe("auto-download", () => {
  it("takes others' new photos and videos once", () => {
    expect(wantsSaving(m({}), "@me:x", 500, new Set())).toBe(true);
    expect(wantsSaving(m({ type: "m.video" }), "@me:x", 500, new Set())).toBe(true);
    for (const skip of [{ type: "m.file" }, { sticker: true }, { sender: "@me:x" }, { ts: 100 }, { id: "local-1" }, { mxc: undefined }])
      expect(wantsSaving(m(skip as Partial<Msg>), "@me:x", 500, new Set())).toBe(false);
    expect(wantsSaving(m({}), "@me:x", 500, new Set(["$abc123def"]))).toBe(false);
  });
  it("names files by date and chat, with no path characters", () => {
    expect(saveName(m({}), "Sam / ../Carter 🎉")).toMatch(/^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_Sam  Carter_abc123\.png$/);
    expect(saveName(m({ type: "m.video", mime: undefined, body: "clip" }), "")).toMatch(/_chat_abc123\.mp4$/);
  });
});

describe("what has been saved", () => {
  it("is capped, and what falls off is not saved again", () => {
    let s = { since: 0, done: [] as [string, number][] };
    for (let i = 1; i <= 5; i++) s = rememberSaved(s, `$${i}`, i * 10, 3);
    expect(s.done.map(([id]) => id)).toEqual(["$3", "$4", "$5"]);
    expect(s.since).toBe(21);
  });
});

describe("a sender cannot choose what kind of file is written", () => {
  it("only picture and video endings are used", () => {
    const m = { id: "$abc", ts: 0, type: "m.image", mime: "application/x-msdownload", body: "photo.exe" };
    expect(saveName(m, "Sam")).toMatch(/\.jpg$/);
    expect(saveName({ ...m, type: "m.video", body: "clip.apk" }, "Sam")).toMatch(/\.mp4$/);
  });
});
