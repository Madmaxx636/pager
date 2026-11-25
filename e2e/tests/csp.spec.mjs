import { test, expect } from "@playwright/test";
import { signIn, openChat } from "./helpers.mjs";

// The web server sends a Content-Security-Policy (see server/Caddyfile; the test server in serve.mjs sends the very same one). It only helps if the app still works under it, and it
// must not be possible to break the app with a later change to the policy without a test noticing. So: sign in (this starts the encryption library, which is WebAssembly), open a page,
// write and send a message, open the settings, and fail if the browser reports a single blocked thing.
test("the app works under its Content-Security-Policy: nothing is blocked while signing in, reading, writing and in the settings", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  const page = await context.newPage();
  const blocked = [];
  // What the browser says it refused (also the "Refused to ..." lines in the console, for anything that does not raise the event).
  await page.addInitScript(() => { document.addEventListener("securitypolicyviolation", (e) => { (window.__csp ??= []).push(`${e.violatedDirective}: ${e.blockedURI}`); }); });
  page.on("console", (m) => { if (/content security policy|refused to (load|execute|create|connect|apply|frame)/i.test(m.text())) blocked.push(m.text()); });
  page.on("pageerror", (e) => { if (/content security policy|unsafe-eval|wasm/i.test(e.message)) blocked.push(e.message); });

  // The policy is really being sent (a test that passes because nothing was sent would prove nothing).
  const headers = (await page.request.get("/")).headers();
  expect(headers["content-security-policy"], "the web server sends a Content-Security-Policy").toContain("script-src 'self'");
  expect(headers["content-security-policy"]).toContain("'wasm-unsafe-eval'");
  expect(headers["content-security-policy"]).toContain("object-src 'none'");
  expect(headers["permissions-policy"]).toContain("microphone=(self)");

  await signIn(page);
  await openChat(page, "Pager team");
  const box = page.getByPlaceholder(/message/i).first();
  await box.fill("A message written under the content security policy");
  await box.press("Enter");
  await expect(page.locator(".timeline .msg", { hasText: "written under the content security policy" })).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Escape");

  // A few more screens, so a lazily loaded part of the app (each is its own file) is fetched too.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /settings/i }).first().click().catch(() => {});
  await page.waitForTimeout(800);

  const events = await page.evaluate(() => window.__csp ?? []);
  expect([...events, ...blocked], "the browser blocked something the app needs").toEqual([]);
  await context.close();
});
