import { test, expect } from "@playwright/test";
import { signIn, snap } from "./helpers.mjs";

// Phone report: for a contact with two accounts shown as one page, the call button showed in one account's chat but not the other's. Which chat is open must not decide it.
test("on a page that merges two networks, the call button shows whichever chat is open", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1180, height: 760 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/143 Mobile Safari/537.36" });
  await context.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), (route) => route.fulfill({ status: 200, body: "" }));
  const page = await context.newPage();
  await signIn(page);
  const call = page.getByRole("button", { name: "Call", exact: true });
  const rows = page.locator(".chat-row", { hasText: "Dana Brooks" });
  await expect(rows).toHaveCount(2);

  await rows.filter({ hasText: "late" }).click();
  await expect(page.locator(".chat-title")).toContainText("Dana Brooks");
  await page.getByRole("button", { name: "Show as one" }).click();
  // Shown as one, the number of the WhatsApp chat can be dialled.
  await expect(call).toBeVisible();
  await snap(page, "32-merged-call");

  // And from the other chat of the pair.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pager:nav", { detail: "home" })));
  await page.locator(".chat-row", { hasText: "Dana Brooks" }).first().click();
  await expect(call).toBeVisible();
});
