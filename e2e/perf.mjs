// How heavy the desktop app is: the real Electron app (its own profile, your Pager is untouched) against the test server with months of chats.
//   node stack.mjs up && node stack.mjs seed && HISTORY_SCALE=0.3 node stack.mjs history      once
//   node perf.mjs [seconds idle, default 45]
// Measures: how long a start takes (first start with a sign-in, then a normal start with a saved session), the memory each process holds, the CPU the app uses
// while it just sits there (list showing, then a chat open, then minimised), the page's JavaScript heap, and the long tasks (>50 ms) in the page.
import { _electron as electron } from "@playwright/test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE ??= "ubuntu24.04-x64";
const root = resolve(import.meta.dirname, ".."), desktop = resolve(root, "desktop");
const IDLE = Number(process.argv[2] ?? 45);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
cpSync(resolve(root, "app/dist"), resolve(desktop, "app-dist"), { recursive: true });
const profile = mkdtempSync(resolve(tmpdir(), "pager-perf-"));
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : "?");

async function launch() {
  const t0 = Date.now();
  const app = await electron.launch({ executablePath: resolve(desktop, "node_modules/electron/dist/electron"), args: ["--no-sandbox", "--ozone-platform=x11", ...(process.env.PERF_ARGS ? process.env.PERF_ARGS.split(" ") : []), `--user-data-dir=${profile}`, desktop], cwd: desktop });
  const page = await app.firstWindow();
  const tWindow = Date.now() - t0;
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 20, y: 20, width: 1180, height: 800 }); w.blur(); });
  await page.addInitScript(() => {
    window.__long = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ entryTypes: ["longtask"] }); } catch { /* not supported */ }
  });
  return { app, page, t0, tWindow };
}

async function metrics(app) {
  return app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type === "Tab" ? "Page" : m.type, cpu: m.cpu.percentCPUUsage, mb: Math.round((m.memory.privateBytes ?? m.memory.workingSetSize) / 1024), ws: Math.round(m.memory.workingSetSize / 1024) })));
}

async function idle(app, page, label, seconds) {
  const samples = [];
  for (let i = 0; i < Math.max(2, Math.round(seconds / 5)); i++) { await sleep(5000); samples.push(await metrics(app)); }
  const by = {};
  for (const s of samples) for (const m of s) { const k = (by[m.type] ??= { cpu: 0, mb: 0, n: 0 }); k.cpu += m.cpu; k.mb = Math.max(k.mb, m.mb); }
  const rows = Object.entries(by).map(([type, v]) => `${type} ${fmt(v.cpu / samples.length, 1)}% ${v.mb} MB`);
  const total = samples.at(-1).reduce((a, m) => a + m.mb, 0), cpu = Object.values(by).reduce((a, v) => a + v.cpu / samples.length, 0);
  const heap = await page.evaluate(() => ({ js: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576), nodes: document.getElementsByTagName("*").length, rest: document.documentElement.hasAttribute("data-still"), run: document.getAnimations().filter((a) => a.playState === "running").length, focus: document.hasFocus() })).catch(() => ({ js: 0, nodes: 0 }));
  console.log(`  ${label.padEnd(22)} CPU ${fmt(cpu, 1).padStart(5)}%   memory ${String(total).padStart(4)} MB   (${rows.join(", ")})   page JS heap ${heap.js} MB, ${heap.nodes} DOM nodes; resting=${heap.rest} running animations=${heap.run} focus=${heap.focus}`);
}

async function firstStart() {
  const { app, page, t0, tWindow } = await launch();
  await page.waitForLoadState("domcontentloaded"); const tLoaded = Date.now() - t0;
  await page.evaluate(() => { localStorage.setItem("pager.server", "http://127.0.0.1:18081"); }); await page.reload();
  await page.getByLabel("Username").fill("alice"); await page.locator('input[type="password"]').fill("pw-alice");
  const tForm = Date.now() - t0;
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.locator(".chat-row").first().waitFor({ timeout: 90_000 }); const tList = Date.now() - t0;
  let quiet = 0;
  for (let i = 0; i < 25 && quiet < 4; i++) {                                // the recovery key screen and the tour of a new account
    await page.waitForTimeout(700);
    const key = page.locator(".modal, [role=dialog], .overlay").filter({ hasText: "recovery key" }).first();
    if (await key.isVisible().catch(() => false)) { quiet = 0; await key.getByLabel("I saved my recovery key").check({ timeout: 1500 }).catch(() => {}); await key.getByRole("button", { name: /^Done$|^Close$/ }).click({ timeout: 1500 }).catch(() => {}); continue; }
    if (await page.getByRole("button", { name: "Skip tour" }).isVisible().catch(() => false)) { quiet = 0; await page.getByRole("button", { name: "Skip tour" }).click().catch(() => {}); continue; }
    quiet++;
  }
  console.log(`first start (sign-in):  window ${tWindow} ms, page loaded ${tLoaded} ms, sign-in form ${tForm} ms, page list showing ${tList} ms`);
  await sleep(4000);
  return { app, page };
}

async function normalStart() {
  const { app, page, t0, tWindow } = await launch();
  await page.locator(".chat-row").first().waitFor({ timeout: 90_000 }); const tList = Date.now() - t0;
  const nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : {}; });
  const wasm = await page.evaluate(() => performance.getEntriesByType("resource").filter((r) => /wasm|index-|jsx-runtime/.test(r.name)).map((r) => `${r.name.split("/").pop()}: ${Math.round(r.duration)} ms`)).catch(() => []);
  console.log(`normal start:           window ${tWindow} ms, DOMContentLoaded ${nav.dcl} ms, page list showing ${tList} ms`);
  if (wasm.length) console.log(`  loaded: ${wasm.join("; ")}`);
  await sleep(3000);
  return { app, page };
}

console.log(`desktop app performance (${new Date().toISOString().slice(0, 16)}Z), idle samples over ${IDLE} s each\n`);
let { app } = await firstStart();
await app.close(); await sleep(1500);
const { app: app2, page } = await normalStart();
if (process.env.PERF_NOANIM === "1") { await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important; }" }); console.log("(all animations switched off for this run)"); }
await idle(app2, page, "list showing", IDLE);
await page.getByRole("button", { name: "Skip tour" }).click({ timeout: 1000 }).catch(() => {});
await page.locator(".chat-row", { hasText: "Family group" }).first().click(); await sleep(3000);
await idle(app2, page, "a chat open", IDLE);
const long1 = await page.evaluate(() => window.__long ?? []);
await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize()); await sleep(2000);
await idle(app2, page, "minimised", IDLE);
await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore()); await sleep(2500);
await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); await sleep(2500);
const vis = await page.evaluate(() => document.visibilityState).catch(() => "?");
await idle(app2, page, `in the tray (${vis})`, IDLE);
await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
await app2.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); }); await page.mouse.move(400, 300); await page.mouse.click(400, 300); await sleep(1500);
const front = await page.evaluate(() => ({ resting: document.documentElement.hasAttribute("data-still"), running: document.getAnimations().filter((a) => a.playState === "running" && a.iterations === Infinity || (a.effect?.getComputedTiming?.().iterations === Infinity && a.playState === "running")).length }));
console.log(`  when in front          resting: ${front.resting}, endless animations running: ${front.running}`);
const long = await page.evaluate(() => window.__long ?? []);
console.log(`\nlong tasks (>50 ms) in the page since it started: ${long.length}${long.length ? `  (${long.slice(0, 12).join(", ")} ms)` : ""}; before minimising ${long1.length}`);
await app2.close();
rmSync(profile, { recursive: true, force: true }); rmSync(resolve(desktop, "app-dist"), { recursive: true, force: true });
