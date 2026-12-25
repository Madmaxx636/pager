import { test, expect } from "@playwright/test";
import { openChat, signIn, snap } from "./helpers.mjs";
import { api, DOMAIN, login } from "../lib.mjs";
import { call } from "../history.mjs";

// "Jump to a date" (the day labels and Page info): a day far back, not loaded yet, is reached and shown. And saved replies under the + button.
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);
const DAY = 86_400_000, NAME = "Date room";
let page, room;

test.beforeAll(async ({ browser }) => {
  const alice = await login("alice"), bob = await login("bob");
  room = (await api(alice, "POST", "/createRoom", { name: NAME, preset: "private_chat", invite: [`@bob:${DOMAIN}`] })).room_id;
  await api(bob, "POST", `/join/${encodeURIComponent(room)}`, {});
  const say = (body, ts, i) => call("PUT", `/rooms/${encodeURIComponent(room)}/send/m.room.message/j${Date.now()}_${i}`, { msgtype: "m.text", body }, { user: "bob", ts });
  const old = Date.now() - 20 * DAY;
  for (let i = 0; i < 5; i++) await say(`the old day ${i}`, old + i * 1000, `a${i}`);
  for (let i = 0; i < 450; i++) await say(`later ${i}`, Date.now() - 10 * DAY + i * 60_000, `b${i}`);
  const context = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  page = await context.newPage(); await signIn(page); await openChat(page, NAME);
});
test.afterAll(async () => { await page.context().close(); });

test("jumping to a day that is not loaded yet", async () => {
  await expect(page.locator(".timeline")).toContainText("later 449");
  await expect(page.locator(".timeline")).not.toContainText("the old day 0");
  await page.locator(".day button").first().click();
  const d = new Date(Date.now() - 20 * DAY);
  await page.getByLabel("Date", { exact: true }).fill(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  await page.getByRole("button", { name: "Jump", exact: true }).click();
  await expect(page.locator(".msg", { hasText: "the old day 0" })).toBeInViewport({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await expect(page.locator(".msg", { hasText: "the old day 0" })).toBeInViewport();     // (and it stays there: nothing pulls the page back down)
  await snap(page, "jump-to-date");
});

test("a saved reply goes into the message box, and the list can be edited", async () => {
  await page.getByRole("button", { name: "Attach" }).click();
  await page.getByRole("button", { name: "Saved replies" }).click();
  await page.getByRole("button", { name: "On my way" }).click();
  const box = page.getByPlaceholder(/Message|Add a message/);
  await expect(box).toHaveValue("On my way");
  await page.getByRole("button", { name: "Attach" }).click();
  await page.getByRole("button", { name: "Saved replies" }).click();
  await page.getByRole("button", { name: "Edit list" }).click();
  await page.getByLabel("One reply per line").fill("See you there\nBusy now");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Busy now" }).click();
  await expect(box).toHaveValue("On my way Busy now");
});
