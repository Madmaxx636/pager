// Pager desktop shell: loads the bundled web client in a window, adds a tray icon, native notifications,
// an unread badge, close-to-tray and launch-at-login. Everything else is the shared web app.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, session, nativeImage, globalShortcut, screen, powerMonitor, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { readSystemTheme, watchSystemTheme } = require("./system-theme.js");
const { checkForUpdates } = require("./updater.js");
const { startBounds } = require("./windowstate.js");
const { memoryLevel } = require("./memorylevel.js");
const { saveInto } = require("./savefile.js");

app.commandLine.appendSwitch("ozone-platform-hint", "auto"); // native Wayland when available

const prefsFile = path.join(app.getPath("userData"), "desktop.json");
// A small log of what went wrong (page errors, a page or graphics process that died, a page that stopped answering): userData/pager.log, kept to about 200 KB.
const logFile = path.join(app.getPath("userData"), "pager.log");
function note(line) {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 200_000) fs.renameSync(logFile, logFile + ".old");
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch { /* the log is a convenience */ }
}
let lastBeat = Date.now();
// How this run was set up, for the problem log (the display server matters for how the window draws).
note(`started: Pager ${app.getVersion()}, Electron ${process.versions.electron}, ${process.platform}, session ${process.env.XDG_SESSION_TYPE ?? "?"}, desktop ${process.env.XDG_CURRENT_DESKTOP ?? "?"}${process.env.WAYLAND_DISPLAY ? ", Wayland" : ""}`);
ipcMain.on("log", (_e, line) => note(`page: ${line}`));
ipcMain.on("beat", () => { lastBeat = Date.now(); });
app.on("child-process-gone", (_e, d) => note(`${d.type} process gone: ${d.reason} (exit ${d.exitCode})`));
const readPrefs = () => { try { return { closeToTray: true, startMinimized: false, ...JSON.parse(fs.readFileSync(prefsFile, "utf8")) }; } catch { return { closeToTray: true, startMinimized: false }; } };
let prefs = readPrefs();
const savePrefs = () => { try { fs.mkdirSync(path.dirname(prefsFile), { recursive: true }); fs.writeFileSync(prefsFile, JSON.stringify(prefs)); } catch { /* read-only profile */ } };

// Memory: the graphics process costs about 30 MB and a scrolling chat list does not need it, so it is off unless you switch on "Smooth
// graphics" in Settings. The disk cache for downloaded pictures is capped.
if (!prefs.smoothGraphics) app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disk-cache-size", String(64 * 1024 * 1024));
// The page's script heap is capped well under the total budget (idle 200-300 MB, never over 400 MB, 500 MB at the very most), and Chromium's
// low-memory mode makes its caches and buffers smaller. gc is exposed so the memory watcher below can ask for a clean-up.
app.commandLine.appendSwitch("js-flags", `--max-old-space-size=${prefs.lowEnd ? 160 : 256} --expose-gc`);
// Low-end device mode (Settings > System): draw without the graphics chip and without smooth scrolling, and keep a smaller memory budget.
if (prefs.lowEnd) { app.disableHardwareAcceleration(); app.commandLine.appendSwitch("disable-smooth-scrolling"); app.commandLine.appendSwitch("enable-low-end-device-mode"); }
// A window behind another one must keep drawing: otherwise new messages only show up once you click it (the page's own animations pause when it is unfocused).
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
// Alert sounds are played by the page itself; without this the browser engine keeps them silent until you have clicked in the window,
// which is why a message that arrived while Pager sat in the tray sometimes made no sound.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
// Windows only shows a program's notifications when they carry the same identity as its Start menu entry.
if (process.platform === "win32") app.setAppUserModelId("app.pager.desktop");
app.commandLine.appendSwitch("renderer-process-limit", "1");

const shownNotifications = new Set();
let awayInTray = false, minimized = false;   // the window was hidden to the tray / minimised (from events: on Wayland the system's own answer to "is it visible" is not reliable)
let win = null, tray = null, quitting = false, unread = 0, themeWatched = false, watchdogStarted = false, badgePng, crashes = [];
const hidden = process.argv.includes("--hidden");

/** Linux: what a process really costs, with memory it shares with the others (the libraries, the engine's code) divided between them (the "Pss" line of /proc). Electron's own
 *  numbers count that shared memory once per process: the app showed 800 to 1000 MB while it held about 500, sat in the "high" level all day and kept cutting every page back. */
function linuxPssMb(pid) {
  try { const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")); return m ? Math.round(Number(m[1]) / 1024) : undefined; } catch { return undefined; }
}
/** What the app's processes hold, in MB, summed. This is the number the limits below are about. */
function memoryNow() {
  const parts = app.getAppMetrics().map((m) => ({ type: m.type === "Tab" ? "Page" : m.type, mb: (process.platform === "linux" ? linuxPssMb(m.pid) : undefined) ?? Math.round((m.memory.privateBytes ?? m.memory.workingSetSize) / 1024) }));
  return { total: parts.reduce((a, p) => a + p.mb, 0), parts };
}
let lastLevel = "ok", lastGc = 0;
/** Over 700 MB the page gives back what it can; over 1000 it gives back hard; in the tray it keeps next to nothing. */
function watchMemory() {
  if (!win || win.isDestroyed()) return;
  const { total } = memoryNow();
  // (Not win.isVisible(): see memorylevel.js. Hidden means hidden or minimised by an event we saw.)
  const level = memoryLevel({ hidden: awayInTray || minimized, total, previous: lastLevel });
  if (level !== lastLevel) note(`memory level ${level} (${total} MB${awayInTray ? ", in the tray" : minimized ? ", minimised" : ""})`);
  if (level !== "ok" || lastLevel !== "ok") win.webContents.send("memory", level);
  // (A full clean-up stops the page for a moment, so not every 20 seconds: when the level changes, and then at most every 3 minutes.)
  if (level !== "ok" && (level !== lastLevel || Date.now() - lastGc > 180_000)) { lastGc = Date.now(); win.webContents.executeJavaScript("typeof gc === 'function' && gc()").catch(() => {}); }
  lastLevel = level;
}

/** The window and tray icon: the one you picked, or the original. */
function currentIcon(size) {
  const base = prefs.iconPng ? nativeImage.createFromDataURL(prefs.iconPng) : nativeImage.createFromPath(path.join(__dirname, "build", "icon.png"));
  return size ? base.resize({ width: size, height: size }) : base;
}
function applyIcon() {
  try { if (win && !win.isDestroyed()) win.setIcon(currentIcon()); } catch { /* not every desktop allows it */ }
  try { if (tray) tray.setImage(prefs.iconPng ? currentIcon(22) : nativeImage.createFromPath(path.join(__dirname, "build", "tray.png")).resize({ width: 22, height: 22 })); } catch { /* ignore */ }
}

/** Windows has no badge count: the unread number is drawn over the taskbar icon instead (the page makes the little picture). */
function applyOverlay() {
  if (process.platform !== "win32" || !win || win.isDestroyed()) return;
  try { win.setOverlayIcon(unread && badgePng ? nativeImage.createFromDataURL(badgePng) : null, unread ? `${unread} unread` : ""); } catch { /* not supported here */ }
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    ...startBounds(prefs.bounds, screen.getAllDisplays().map((d) => d.workArea)),
    minWidth: 360, minHeight: 500, show: false, autoHideMenuBar: true, backgroundColor: "#0b0e13", title: "Pager",
    // Linux: the window's own title bar flickered and hid its buttons when maximized on KDE. Pager draws a thin bar of its own (see .titlebar in the app)
    // and Electron adds the minimize, maximize and close buttons on top of it, the same whether the window is maximized or not.
    ...(process.platform === "linux" ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#0b0e13", symbolColor: "#c9d1d9", height: 36 } } : {}),
    icon: prefs.iconPng ? currentIcon() : path.join(__dirname, "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  if (prefs.maximized) win.maximize();
  win.loadFile(path.join(__dirname, "app-dist", "index.html"));
  win.once("ready-to-show", () => { applyOverlay(); if (!(hidden || prefs.startMinimized) || !tray) win.show(); });

  // Links in messages open in the real browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:|^mailto:|^geo:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  // The window only ever shows the app's own page. Anything else (a link, or a file dropped on the window, which would otherwise open in its place) is stopped.
  const appPage = require("node:url").pathToFileURL(path.join(__dirname, "app-dist", "index.html")).href;
  win.webContents.on("will-navigate", (e, url) => { if (url.split("#")[0] === appPage) return; e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); });

  // Spell check with suggestions, plus the usual edit menu, in a right-click menu.
  win.webContents.on("context-menu", (_e, p) => {
    const items = [];
    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      if (!p.dictionarySuggestions.length) items.push({ label: "No suggestions", enabled: false });
      items.push({ label: "Add to dictionary", click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: "separator" });
    }
    if (p.isEditable) items.push({ role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy }, { role: "paste", enabled: p.editFlags.canPaste }, { role: "selectAll" });
    else if (p.selectionText) items.push({ role: "copy" });
    if (p.linkURL) items.push({ type: "separator" }, { label: "Copy link address", click: () => require("electron").clipboard.writeText(p.linkURL) });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  // Follow the desktop's colors (KDE Plasma, GNOME, Windows, macOS) and tell the page when they change.
  const sendTheme = (t) => { if (win && !win.isDestroyed()) win.webContents.send("system-theme", t); };
  if (!themeWatched) { themeWatched = true; watchSystemTheme(sendTheme); }

  win.on("close", (e) => {
    // The normal (not maximised, not minimised) rectangle: getBounds() of a minimised window on Windows is -32000,-32000 and the window then opened out of sight.
    prefs.bounds = win.getNormalBounds(); prefs.maximized = win.isMaximized(); savePrefs();
    if (!quitting && prefs.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
  win.on("closed", () => { win = null; awayInTray = false; minimized = false; });
  win.on("hide", () => { awayInTray = true; }); win.on("minimize", () => { minimized = true; });
  for (const ev of ["show", "restore", "focus"]) win.on(ev, () => { awayInTray = false; minimized = false; });
  win.on("session-end", () => { quitting = true; });   // Windows: the user is logging off or shutting down
  // A page that died, or went blank, starts again by itself, and the reason is written down.
  // (At most three times a minute: a page that dies the moment it starts would otherwise reload for ever.)
  win.webContents.on("render-process-gone", (_e, d) => {
    note(`page process gone: ${d.reason} (exit ${d.exitCode})`);
    if (!win || win.isDestroyed() || d.reason === "clean-exit") return;
    const now = Date.now(); crashes = crashes.filter((t) => now - t < 60_000); crashes.push(now);
    if (crashes.length > 3) { note("the page keeps dying: not starting it again"); return; }
    setTimeout(() => { if (win && !win.isDestroyed()) win.reload(); }, 500);
  });
  win.webContents.on("unresponsive", () => note("page stopped responding"));
  win.webContents.on("responsive", () => note("page responds again"));
  win.webContents.on("did-fail-load", (_e, code, desc) => note(`page failed to load: ${desc} (${code})`));
  win.webContents.on("did-finish-load", () => { lastBeat = Date.now(); });
  for (const ev of ["show", "restore", "focus"]) win.on(ev, () => { lastBeat = Date.now(); });
  // Nothing from the page for a while although the window is on screen: the page is blank or stuck. Start it again.
  if (!watchdogStarted) {
    watchdogStarted = true;
    // After the computer sleeps, this check runs before the page has had a moment to say it is alive, and the gap looked like a stuck page: a healthy page was
    // reloaded on waking (four times on 12-04, each time just after the connection came back). A check that itself ran late means the computer was asleep.
    let lastTick = Date.now();
    powerMonitor.on("resume", () => { lastBeat = Date.now(); });
    setInterval(() => {
      const now = Date.now(), slept = now - lastTick > 40_000; lastTick = now;
      if (slept || !win || win.isDestroyed() || awayInTray || minimized) { lastBeat = now; return; }
      if (Date.now() - lastBeat > 45_000) { note("no sign of life from the page for 45 s: reloading it"); lastBeat = Date.now(); win.reload(); }
    }, 15_000).unref();
  }
  ipcMain.removeAllListeners("repaint");
  ipcMain.on("repaint", () => { if (win && !win.isDestroyed() && win.isVisible()) win.webContents.invalidate(); });
  // Whether the window is really in front of you: the page can't tell when another window sits on top of it (Wayland especially).
  const sendActive = () => { if (win && !win.isDestroyed()) win.webContents.send("window-active", !awayInTray && !minimized && win.isFocused()); };
  for (const ev of ["focus", "blur", "show", "hide", "minimize", "restore"]) win.on(ev, sendActive);
  // Coming back from the tray, the taskbar or behind another window: the page may still show what it drew before it was hidden (Windows especially).
  for (const ev of ["show", "restore", "focus"]) win.on(ev, () => { if (win && !win.isDestroyed()) { win.webContents.invalidate(); setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.invalidate(); }, 250); } });
  win.webContents.on("did-finish-load", sendActive);
}

// Which server this app talks to is kept by the web app inside the window; ask it.
async function serverUrl() {
  try { const raw = await win.webContents.executeJavaScript('localStorage.getItem("pager.session")'); return raw ? JSON.parse(raw).baseUrl || "" : ""; } catch { return ""; }
}
async function updates(quiet) { if (win && !win.isDestroyed()) await checkForUpdates({ server: await serverUrl(), win, quiet }); }

function updateTray() {
  if (!tray) return;
  tray.setToolTip(unread ? `Pager — ${unread} unread` : "Pager");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: unread ? `Open Pager (${unread} unread)` : "Open Pager", click: showWindow },
    { label: "Check for updates", click: () => void updates(false) },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

const LOGIN_NAME = "Pager";
const autostartFile = path.join(os.homedir(), ".config", "autostart", "pager.desktop");
function setAutostart(on) {
  if (process.platform === "linux") {
    if (!on) { try { fs.unlinkSync(autostartFile); } catch { /* already off */ } return; }
    const exec = process.env.APPIMAGE || process.execPath;
    fs.mkdirSync(path.dirname(autostartFile), { recursive: true });
    fs.writeFileSync(autostartFile, `[Desktop Entry]\nType=Application\nName=Pager\nExec="${exec}" --hidden\nIcon=pager\nX-GNOME-Autostart-enabled=true\n`);
  } else {
    // Windows: the entry has a name of its own so the uninstaller knows what to remove; an entry an older version made under the default name is switched off first.
    app.setLoginItemSettings({ openAtLogin: false, args: ["--hidden"] });
    app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"], name: LOGIN_NAME });
  }
}
// (On Windows the entry is only found again when asked for with the same arguments it was made with; without them the switch showed "off" after a restart.)
const getAutostart = () => (process.platform === "linux" ? fs.existsSync(autostartFile) : app.getLoginItemSettings({ args: ["--hidden"], name: LOGIN_NAME }).openAtLogin || app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.whenReady().then(() => {
    // Restore spell check choices (default: on, in the system language).
    try {
      const ses = session.defaultSession;
      ses.setSpellCheckerEnabled(prefs.spell?.enabled ?? true);
      const wanted = (prefs.spell?.languages ?? [app.getLocale()]).filter((l) => ses.availableSpellCheckerLanguages.includes(l));
      if (wanted.length) ses.setSpellCheckerLanguages(wanted);
    } catch { /* spell check unavailable */ }
    const allowed = new Set(["notifications", "media", "geolocation", "clipboard-sanitized-write", "fullscreen"]);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "Pager", submenu: [
        { label: `Pager ${app.getVersion()}`, enabled: false },
        { label: "Check for updates", click: () => void updates(false) },
        { label: "Show the problem log", click: () => shell.showItemInFolder(logFile) },
        { type: "separator" },
        { label: "Quit", accelerator: process.platform === "darwin" ? "Cmd+Q" : "Ctrl+Q", click: () => { quitting = true; app.quit(); } },
      ] },
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));

    try { tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "build", "tray.png")).resize({ width: 22, height: 22 })); tray.on("click", () => (win && win.isVisible() && win.isFocused() ? win.hide() : showWindow())); updateTray(); applyIcon(); } catch { tray = null; }
    // Downloaded installers from earlier updates are no longer needed.
    fs.rm(path.join(app.getPath("userData"), "updates"), { recursive: true, force: true }, () => {});
    createWindow();
    powerMonitor.on("shutdown", () => { quitting = true; });   // (Linux, macOS; the module can only be used once the app is ready)
    // Look for a newer version a minute after starting, then every hour.
    setTimeout(() => void updates(true), 60_000); setInterval(() => void updates(true), 60 * 60_000);
    // Bring Pager forward from anywhere (not every Linux desktop allows global shortcuts, so failure is fine).
    try { globalShortcut.register("CommandOrControl+Alt+P", () => (win && win.isVisible() && win.isFocused() ? win.hide() : showWindow())); } catch { /* unsupported */ }

    // Test hooks: PAGER_SHOT=/path/out.png renders the window once, saves a screenshot and exits.
    // PAGER_EVAL runs a script in the page first (used by automated checks).
    if (process.env.PAGER_SHOT) {
      win.webContents.once("did-finish-load", async () => {
        if (process.env.PAGER_EVAL) { await new Promise((r) => setTimeout(r, 1500)); await win.webContents.executeJavaScript(process.env.PAGER_EVAL).catch(() => {}); }
        setTimeout(async () => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.PAGER_SHOT, img.toPNG());
        quitting = true; app.quit();
        }, Number(process.env.PAGER_WAIT ?? 2500));
      });
    }
  });

  app.on("before-quit", () => { quitting = true; });
  // Logging off or shutting down must not be held up by a window that only hides when closed.
  process.on("SIGTERM", () => { quitting = true; app.quit(); });
  app.on("will-quit", () => globalShortcut.unregisterAll());
  app.on("activate", showWindow);
  app.on("window-all-closed", () => { if (process.platform !== "darwin" && (quitting || !prefs.closeToTray || !tray)) app.quit(); });

  ipcMain.on("notify", (_e, o) => {
    if (!o || typeof o !== "object") return;
    // Kept in the shell log (Settings > Advanced > Logs) so a missing pop-up can be traced: no message text, only what the system did with it.
    if (!Notification.isSupported()) { note("notification: this system says it cannot show notifications"); return; }
    const n = new Notification({ title: String(o.title ?? "Pager"), body: String(o.body ?? ""), silent: !!o.silent, icon: path.join(__dirname, "build", "icon.png") });
    // Held until it is gone: a notification nothing refers to can be cleaned up before you click it, and the click then does nothing.
    // (Some systems never report a pop-up that went away on its own, so after half an hour it is let go anyway: the set would otherwise only grow.)
    shownNotifications.add(n); const gone = setTimeout(() => shownNotifications.delete(n), 30 * 60_000); gone.unref?.(); const forget = () => { clearTimeout(gone); shownNotifications.delete(n); };
    n.on("click", () => {
      forget(); const fresh = !win; showWindow();
      if (!(o.roomId && win)) return;
      const send = () => { if (win && !win.isDestroyed()) win.webContents.send("open-room", String(o.roomId)); };
      // A window that was closed for good is made again by showWindow: the page is not there yet to be told which chat to open.
      if (fresh || win.webContents.isLoading()) win.webContents.once("did-finish-load", () => setTimeout(send, 800)); else send();
    });
    n.on("close", forget); n.on("failed", (_e, err) => { note(`notification failed: ${String(err).slice(0, 120)}`); forget(); });
    n.on("show", () => note("notification shown"));
    n.show();
  });
  // The icon colour you picked in Settings: a PNG from the page, for the window and the tray. An empty one goes back to the original.
  ipcMain.on("icon:set", (_e, png) => {
    const ok = typeof png === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]{20,}$/.test(png) && png.length < 600_000;
    prefs.iconPng = ok ? png : undefined; savePrefs(); applyIcon();
  });
  ipcMain.on("badge", (_e, n, png) => {
    unread = Number(n) || 0; app.setBadgeCount(unread); updateTray();
    badgePng = typeof png === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) && png.length < 20_000 ? png : undefined; applyOverlay();
  });
  // Browser sign-in for networks that need your cookies (Google Messages). Opens a separate, throwaway browser window;
  // nothing from it is kept. Resolves with { field id: cookie value }, or null if the window is closed first.
  ipcMain.handle("cookie-login", (_e, spec) => new Promise((resolve, reject) => {
    let start;
    try { start = new URL(spec && spec.url); } catch { return reject(new Error("Bad sign-in address")); }
    if (start.protocol !== "https:") return reject(new Error("Sign-in address must be https"));
    const fields = Array.isArray(spec.fields) ? spec.fields.slice(0, 40) : [];
    const ses = session.fromPartition(`login-${Date.now()}`); // in memory, discarded with the window
    const platform = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
    ses.setUserAgent(`Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`);
    const w = new BrowserWindow({ width: 520, height: 740, parent: win || undefined, title: "Sign in", autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearInterval(timer); if (!w.isDestroyed()) w.destroy(); resolve(v); };
    const timer = setInterval(async () => {
      try {
        const all = await ses.cookies.get({});
        const out = {}; let ok = true;
        for (const f of fields) {
          const src = (f.sources || []).find((s) => s.type === "cookie");
          const dom = ((src && src.cookie_domain) || "").replace(/^\./, "");
          const hit = src && all.find((c) => c.name === src.name && (!dom || c.domain.replace(/^\./, "").endsWith(dom)));
          if (hit) out[f.id] = hit.value; else if (f.required) ok = false;
        }
        if (ok && fields.length) finish(out);
      } catch { /* keep polling */ }
    }, 1500);
    w.on("closed", () => finish(null));
    w.webContents.setWindowOpenHandler(({ url }) => { try { if (new URL(url).protocol === "https:") w.loadURL(url); } catch { /* ignore */ } return { action: "deny" }; });
    w.loadURL(spec.url).catch((e) => { if (!done) { done = true; clearInterval(timer); if (!w.isDestroyed()) w.destroy(); reject(e); } });
  }));
  ipcMain.handle("memory:get", () => memoryNow());
  // The shell's own problem log (a page or graphics process that died, a page that stopped answering), for Settings > Advanced > Logs.
  ipcMain.handle("log:read", () => { try { return fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).slice(-150).join("\n"); } catch { return ""; } });
  // The app tells us its colours so the buttons in the title bar match the theme.
  ipcMain.on("titlebar:set", (_e, o) => {
    if (process.platform !== "linux" || !win || win.isDestroyed() || !o || typeof o.color !== "string" || typeof o.symbolColor !== "string") return;
    try { win.setTitleBarOverlay({ color: o.color.slice(0, 40), symbolColor: o.symbolColor.slice(0, 40), height: 36 }); } catch { /* not supported here */ }
  });
  setInterval(watchMemory, 20_000);
  ipcMain.handle("system-theme", () => readSystemTheme());
  // The encryption library is a WebAssembly file inside the bundled web app; the page cannot fetch it from disk, so we read it for it.
  ipcMain.handle("crypto-wasm", () => {
    const dir = path.join(__dirname, "app-dist", "assets");
    const file = fs.readdirSync(dir).find((f) => /^matrix_sdk_crypto_wasm_bg.*\.wasm$/.test(f));
    return file ? fs.readFileSync(path.join(dir, file)) : null;
  });
  ipcMain.handle("spell:get", () => {
    const ses = session.defaultSession;
    return { enabled: ses.isSpellCheckerEnabled(), languages: ses.getSpellCheckerLanguages(), available: ses.availableSpellCheckerLanguages };
  });
  ipcMain.on("spell:set", (_e, o) => {
    const ses = session.defaultSession;
    if (typeof o?.enabled === "boolean") ses.setSpellCheckerEnabled(o.enabled);
    if (Array.isArray(o?.languages)) { const ok = o.languages.filter((l) => ses.availableSpellCheckerLanguages.includes(l)); if (ok.length) ses.setSpellCheckerLanguages(ok); }
    prefs.spell = { enabled: ses.isSpellCheckerEnabled(), languages: ses.getSpellCheckerLanguages() }; savePrefs();
  });
  ipcMain.on("hostname", (e) => { e.returnValue = os.hostname(); });
  ipcMain.handle("autostart:get", getAutostart);
  ipcMain.on("autostart:set", (_e, on) => setAutostart(!!on));
  // Only the settings the shell itself uses (the page could otherwise overwrite the window position or the icon through this).
  ipcMain.on("prefs", (_e, p) => {
    if (!p || typeof p !== "object") return;
    for (const k of ["closeToTray", "startMinimized", "smoothGraphics", "lowEnd"]) if (typeof p[k] === "boolean") prefs[k] = p[k];
    savePrefs();
  });
  // Auto-download: the page asks for a folder once; files are only ever written into the folder picked here, under a cleaned-up name.
  ipcMain.handle("save:pick", async () => {
    const r = await dialog.showOpenDialog(win, { title: "Save photos and videos to", defaultPath: prefs.saveDir || app.getPath("pictures"), properties: ["openDirectory", "createDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    prefs.saveDir = r.filePaths[0]; savePrefs(); return prefs.saveDir;
  });
  ipcMain.handle("save:folder", () => prefs.saveDir ?? null);
  ipcMain.on("save:off", () => { delete prefs.saveDir; savePrefs(); });
  ipcMain.handle("save:write", async (_e, name, bytes) => {
    if (!prefs.saveDir || typeof name !== "string" || !(bytes instanceof Uint8Array)) throw new Error("auto-download is off");
    await saveInto(prefs.saveDir, name, bytes);
  });
  ipcMain.on("zoom", (_e, z) => { if (win && typeof z === "number" && z >= 0.5 && z <= 3) win.webContents.setZoomFactor(z); });
}
