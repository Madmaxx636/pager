import { test, expect } from "@playwright/test";
import { signIn, openChat } from "./helpers.mjs";

// The saved copy of your chats (what the app shows at once on the next start, before the server has answered) is one record per chat plus an index, and a save writes only the chats that
// changed. (It used to be one record holding everything, which stopped the page for 75 to 500 ms after every burst of messages once an account had a few hundred chats.)
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
let page, context;

/** What is in the app's saved copy: all the keys, read straight from IndexedDB. */
const keys = () => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open("pager", 1);
  r.onsuccess = () => { const q = r.result.transaction("kv").objectStore("kv").getAllKeys(); q.onsuccess = () => res(q.result.map(String)); };
}));
const waitForSave = () => page.waitForTimeout(4200);        // (a save follows 3 seconds after the last change)

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  page = await context.newPage();
  await signIn(page);
  await waitForSave();
});
test.afterAll(async () => { await context.close(); });

test("the saved copy is one record per chat and an index, and nothing of the old one-piece kind", async () => {
  const all = await keys();
  expect(all).toContain("cache2:meta");
  const chats = all.filter((k) => k.startsWith("cache2:chat:"));
  expect(chats.length).toBeGreaterThanOrEqual(6);                       // the seeded chats
  expect(all).not.toContain("cache");
});

test("a new message writes its own chat, not all of them", async () => {
  await openChat(page, "Pager team");
  await waitForSave();
  // spy on what is written from now on
  await page.evaluate(() => { window.__puts = []; const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { try { window.__puts.push(String(k)); } catch { /* ignore */ } return put.call(this, v, k); }; });
  const box = page.getByPlaceholder(/message/i).first();
  await box.fill("a message that changes one chat only"); await box.press("Enter");
  await expect(page.locator(".timeline .msg", { hasText: "changes one chat only" })).toBeVisible({ timeout: 20_000 });
  await waitForSave();
  const puts = await page.evaluate(() => window.__puts ?? []);
  const chatPuts = [...new Set(puts.filter((k) => k.startsWith("cache2:chat:")))];
  expect(puts).toContain("cache2:meta");
  expect(chatPuts.length, `these chats were written: ${chatPuts.join(", ")}`).toBeGreaterThanOrEqual(1);
  expect(chatPuts.length, "a save wrote (nearly) every chat").toBeLessThanOrEqual(3);
});

test("the next start shows the chats from the saved copy, even when the server cannot be reached", async () => {
  await page.route(/\/(_matrix|api)\//, (r) => r.abort());
  await page.reload();
  await expect(page.locator(".chat-row", { hasText: "Pager team" }).first()).toBeVisible({ timeout: 15_000 });
  expect(await page.locator(".chat-row").count()).toBeGreaterThanOrEqual(6);
  await page.unroute(/\/(_matrix|api)\//);
});

test("a copy of the older one-piece kind is read once and then saved the new way", async () => {
  // make an old-style copy from the new one, and take the new one away
  const made = await page.evaluate(async () => {
    const wait = (r) => new Promise((res) => { r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); });
    const db = await wait(indexedDB.open("pager", 1));
    const range = IDBKeyRange.bound("cache2:chat:", "cache2:chat:\uffff");
    const read = db.transaction("kv").objectStore("kv");
    const meta = await wait(read.get("cache2:meta")), rows = await wait(read.getAll(range));
    const chats = Object.fromEntries(rows.map((c) => [c.id, c]));
    await new Promise((res) => {
      const tx = db.transaction("kv", "readwrite"), st = tx.objectStore("kv");
      st.put({ userId: meta.userId, since: meta.since, chats }, "cache"); st.delete("cache2:meta"); st.delete(range);
      tx.oncomplete = () => res(true);
    });
    return rows.length;
  });
  expect(made).toBeGreaterThanOrEqual(6);
  expect(await keys()).toContain("cache");
  await page.route(/\/(_matrix|api)\//, (r) => r.abort());
  await page.reload();
  await expect(page.locator(".chat-row", { hasText: "Pager team" }).first()).toBeVisible({ timeout: 15_000 });   // read from the old copy
  await page.unroute(/\/(_matrix|api)\//);
  await page.reload();
  await expect(page.locator(".chat-row").first()).toBeVisible({ timeout: 30_000 });
  // (the write follows the first sync after the start, which waits for encryption to be ready: about 20 seconds here)
  await expect.poll(async () => (await keys()).includes("cache2:meta"), { timeout: 60_000, message: "the new kind of copy was not written" }).toBe(true);
  const after = await keys();
  expect(after).toContain("cache2:meta");
  expect(after).not.toContain("cache");
  expect(after.filter((k) => k.startsWith("cache2:chat:")).length).toBeGreaterThanOrEqual(6);
});
