import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import savefile from "./savefile.js";

test("names from other people cannot leave the folder", () => {
  for (const n of ["../../x.jpg", "..\\..\\x.jpg", "/etc/passwd", "...", "CON.png", "a\u0000b.jpg"]) {
    const s = savefile.safeName(n);
    assert.ok(!/[/\\\u0000]/.test(s) && !s.startsWith(".") && s.length > 0, `${n} -> ${s}`);
  }
  assert.equal(savefile.safeName("CON.png"), "_CON.png");
});
test("never writes over a file that is there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pager-save-"));
  await savefile.saveInto(dir, "p.jpg", Buffer.from("a")); await savefile.saveInto(dir, "p.jpg", Buffer.from("b"));
  assert.deepEqual(readdirSync(dir).sort(), ["p (2).jpg", "p.jpg"]);
  rmSync(dir, { recursive: true, force: true });
});

test("only pictures and videos are written", async () => {
  const { saveInto } = await import("./savefile.js");
  await assert.rejects(saveInto("/nonexistent", "photo.exe", new Uint8Array(1)), /not a picture or video/);
  await assert.rejects(saveInto("/nonexistent", "photo.jpg.desktop", new Uint8Array(1)), /not a picture or video/);
});
