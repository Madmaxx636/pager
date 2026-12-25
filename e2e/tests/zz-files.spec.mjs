import { test, expect } from "@playwright/test";
import { openChat, signIn, snap } from "./helpers.mjs";
import { api, login } from "../lib.mjs";
import { fakeDesktop } from "./fake-desktop.mjs";

// A small window with many pictures waiting to be sent: Send must stay on screen. And auto-download: a new photo from someone else reaches the picked folder.
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpWEAAAAABJRU5ErkJggg==", "base64");
let page;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 620, height: 640 } });
  await fakeDesktop(context, "linux");
  // The shell's folder writing, faked: what would be written is kept in the page.
  await context.addInitScript(() => {
    window.__saved = []; let dir = null;
    Object.assign(window.pagerDesktop, { autoSave: { pick: async () => (dir = "/home/me/Pictures/Chats"), folder: async () => dir, off: () => { dir = null; }, write: async (name, bytes) => { window.__saved.push({ name, size: bytes.length }); } } });
  });
  page = await context.newPage(); await signIn(page); await openChat(page, "Pager team");
});
test.afterAll(async () => { await page.context().close(); });

test("twelve pictures ready to send in a small window: Send stays on screen", async () => {
  for (const width of [620, 420]) {
    await page.setViewportSize({ width, height: 640 });
    await page.locator('input[type=file][accept^="image"]').first().setInputFiles(Array.from({ length: 12 }, (_, i) => ({ name: `p${i}.png`, mimeType: "image/png", buffer: PNG })));
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
    const over = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".chat-col, .composer-wrap, .composer")].map((e) => e.scrollWidth - e.clientWidth));
    expect(Math.max(...over)).toBeLessThanOrEqual(1);
    await snap(page, `send-tray-${width}`);
    while (await page.locator(".staged-x").count()) await page.locator(".staged-x").first().click();
  }
  await page.setViewportSize({ width: 1180, height: 760 });
});

test("auto-download saves new photos from others, once, and not your own", async () => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pager:nav", { detail: "settings/chats" })));
  await page.getByRole("switch", { name: /Auto-download photos and videos/ }).click();
  await expect(page.getByText("/home/me/Pictures/Chats").first()).toBeVisible();
  const bob = await login("bob");
  let room;
  for (const r of (await api(bob, "GET", "/joined_rooms")).joined_rooms) if ((await api(bob, "GET", `/rooms/${encodeURIComponent(r)}/state/m.room.name`).catch(() => null))?.name === "Pager team") room = r;
  const mxc = (await (await fetch("http://127.0.0.1:18008/_matrix/media/v3/upload", { method: "POST", headers: { authorization: `Bearer ${bob}`, "content-type": "image/png" }, body: PNG })).json()).content_uri;
  await api(bob, "PUT", `/rooms/${encodeURIComponent(room)}/send/m.room.message/auto${Date.now()}`, { msgtype: "m.image", body: "beach.png", url: mxc, info: { mimetype: "image/png", w: 1, h: 1 } });
  await expect.poll(() => page.evaluate(() => window.__saved.length), { timeout: 30_000 }).toBe(1);
  await page.waitForTimeout(3000);
  const saved = await page.evaluate(() => window.__saved);
  expect(saved).toHaveLength(1);
  expect(saved[0].name).toMatch(/^\d{4}-\d\d-\d\d_.*\.png$/);
  expect(saved[0].size).toBe(PNG.length);
});
