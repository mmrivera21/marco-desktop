// Marco desktop shell. Display and research only: this app never places orders.
"use strict";
const { app, BrowserWindow, Tray, Menu, dialog, shell, screen, nativeImage, Notification, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { spawn, spawnSync } = require("child_process");
const log = require("electron-log/main");
const { autoUpdater } = require("electron-updater");

const IS_WIN = process.platform === "win32";
const PORT = Number(process.env.MARCO_PORT || 8777);           // Marco's port (firewall rule Marco8777 is for 8777)
const BASE = "http://127.0.0.1:" + PORT;
const UPDATE_EVERY_MS = 4 * 3600 * 1000;
const PKG = "marco_engine";
const MANAGED = [PKG, "pine", "run.py", "README.md", "Marco.bat", "requirements.txt", "update_config.json", "backtest_results.json"];
// Pre-rename engine layout. Only used to recognise and move existing installs; the engine's own migration
// (marco_engine/migrate_legacy.py) deletes the old files once this desktop version (1.1.0+) is running it.
const LEGACY = { pkg: "bucko_clone", word: /bucko/i, noBrowserEnv: "BUCKO_NO_BROWSER" };

log.initialize();
log.transports.file.maxSize = 5 * 1024 * 1024;
autoUpdater.logger = log;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const RES = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
const ASSET = (f) => path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "build-res"), f);
const USER = app.getPath("userData");
const SETTINGS_F = path.join(USER, "settings.json");
const LOG_DIR = path.join(USER, "logs");
fs.mkdirSync(LOG_DIR, { recursive: true });

function readJSON(f, d) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return d; } }
function writeJSON(f, o) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2)); } catch (e) { log.warn("write " + f, e.message); } }
let settings = readJSON(SETTINGS_F, {});
const saveSettings = () => writeJSON(SETTINGS_F, settings);

function vt(s) { return (String(s || "0").match(/\d+/g) || ["0"]).slice(0, 4).map(Number); }
function vcmp(a, b) { const x = vt(a), y = vt(b); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }
function payloadVersion(root) {
  for (const pkg of [PKG, LEGACY.pkg]) { try { return fs.readFileSync(path.join(root, pkg, "__init__.py"), "utf8").match(/__version__\s*=\s*"([^"]+)"/)[1]; } catch (e) { /* try the next */ } }
  return null;
}
const isMarcoRoot = (d) => !!d && fs.existsSync(path.join(d, "run.py")) && (fs.existsSync(path.join(d, PKG, "__init__.py")) || fs.existsSync(path.join(d, LEGACY.pkg, "__init__.py")));

function renameOldFolder(root) {
  // A Marco folder whose own name still has the pre-rename name: rename it in place (same parent, so it is instant) while Marco
  // is stopped. Everything inside (settings, access key, logs, stream_config.json, kronos_env) is path-relative and moves with it.
  // Leaves it alone if the new name is taken or the rename fails (e.g. a file in it is open).
  const base = path.basename(root);
  if (!LEGACY.word.test(base)) return root;
  const target = path.join(path.dirname(root), base.replace(/bucko[ _-]*clone/i, "Marco").replace(LEGACY.word, "Marco"));
  if (fs.existsSync(target)) { log.warn("old folder name kept: " + target + " already exists"); return root; }
  try { fs.renameSync(root, target); log.info("renamed Marco folder " + root + " -> " + target); return target; }
  catch (e) { log.warn("could not rename " + root + ": " + e.message); return root; }
}

// ------------------------------------------------------------------ engine (the Python Marco server)
function managedEngineDir() {
  if (process.env.MARCO_ENGINE_DIR) return process.env.MARCO_ENGINE_DIR;
  const local = IS_WIN ? (process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local")) : path.join(USER);
  return path.join(local, "Marco", "engine");     // user-writable, survives app updates; Marco's own updater swaps files here
}

function findExistingInstall() {
  // Marco already installed the old way (started from its own .bat)? Its own desktop shortcuts point at its folder.
  if (!IS_WIN) return null;
  const desk = app.getPath("desktop");
  for (const n of ["Marco Command Center.lnk", "Marco Charts.lnk"]) {
    try { const l = shell.readShortcutLink(path.join(desk, n)); if (isMarcoRoot(l.workingDirectory)) return l.workingDirectory; } catch (e) { /* not there */ }
  }
  return null;
}

function resolveEngineRoot() {
  if (process.env.MARCO_ENGINE_DIR) return { root: process.env.MARCO_ENGINE_DIR, managed: true };
  if (settings.engineRoot && isMarcoRoot(settings.engineRoot)) {
    const r = renameOldFolder(settings.engineRoot);
    if (r !== settings.engineRoot) { settings.engineRoot = r; saveSettings(); }
    return { root: r, managed: r === managedEngineDir() };
  }
  let old = findExistingInstall();
  if (old) { old = renameOldFolder(old); settings.engineRoot = old; saveSettings(); log.info("using existing Marco install", old); return { root: old, managed: false }; }
  const m = managedEngineDir(); settings.engineRoot = m; saveSettings(); return { root: m, managed: true };
}

function seedPayload(root) {
  // Copy the bundled Marco into the engine folder on first run, or when the bundled copy is newer than what is there.
  const src = path.join(RES, "payload");
  const have = payloadVersion(root), bundled = payloadVersion(src);
  if (!bundled || (have && vcmp(have, bundled) >= 0)) return have;
  log.info("seeding Marco " + bundled + " into " + root + " (had " + have + ")");
  fs.mkdirSync(root, { recursive: true });
  for (const it of MANAGED) {
    const s = path.join(src, it), d = path.join(root, it);
    if (!fs.existsSync(s)) continue;
    fs.rmSync(d, { recursive: true, force: true });
    fs.cpSync(s, d, { recursive: true });
  }
  return bundled;
}

function tryPython(cmd, args) {
  try {
    const r = spawnSync(cmd, args.concat(["-c", "import sys;print(sys.executable);print(sys.version_info[0])"]), { timeout: 10000, windowsHide: true, encoding: "utf8" });
    if (r.status === 0) { const [exe, major] = r.stdout.trim().split(/\r?\n/); if (major === "3" && exe && fs.existsSync(exe)) return exe; }
  } catch (e) { /* ignore */ }
  return null;
}

function findPython() {
  // Same order as Marco.bat (so Kronos keeps using the PC's full Python), then the Python bundled inside the app.
  const bundled = IS_WIN ? path.join(RES, "python", "python.exe") : null;
  if (settings.python === "bundled" && bundled && fs.existsSync(bundled)) return { exe: bundled, bundled: true };
  const c = [];
  if (IS_WIN) {
    c.push(["python", []], ["py", ["-3"]]);
    const la = process.env.LOCALAPPDATA || "";
    try { for (const d of fs.readdirSync(path.join(la, "Programs", "Python")).filter((x) => /^Python3/i.test(x)).sort().reverse()) c.push([path.join(la, "Programs", "Python", d, "python.exe"), []]); } catch (e) { /* none */ }
  } else c.push(["python3", []], ["python", []]);
  for (const [cmd, args] of c) { const exe = tryPython(cmd, args); if (exe && !/WindowsApps/i.test(exe)) return { exe, bundled: false }; }
  if (bundled && fs.existsSync(bundled)) return { exe: bundled, bundled: true };
  return null;
}

function getJSON(url, timeout = 2500) {
  return new Promise((res) => {
    const req = http.get(url, { timeout }, (r) => { let b = ""; r.on("data", (d) => (b += d)); r.on("end", () => { try { res(JSON.parse(b)); } catch (e) { res(null); } }); });
    req.on("error", () => res(null)); req.on("timeout", () => { req.destroy(); res(null); });
  });
}
const status = () => getJSON(BASE + "/api/status");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureFirewall(root) {
  // Same one-time step Marco.bat does, so the phone link keeps working when the app starts Marco.
  if (!IS_WIN || process.env.MARCO_SKIP_FIREWALL) return;
  try {
    const rule = "name=Marco8777";
    if (spawnSync("netsh", ["advfirewall", "firewall", "show", "rule", rule], { windowsHide: true }).status === 0) return;
    if (fs.existsSync(path.join(root, ".fw_declined"))) return;
    const add = ["advfirewall", "firewall", "add", "rule", rule, "dir=in", "action=allow", "protocol=TCP", "localport=8777", "remoteip=LocalSubnet,100.64.0.0/10", "profile=any"];
    if (spawnSync("netsh", add, { windowsHide: true }).status === 0) return;
    spawnSync("powershell", ["-NoProfile", "-Command", "try { Start-Process netsh -Verb RunAs -Wait -ArgumentList '" + add.join(" ") + "' } catch { }"], { windowsHide: true, timeout: 120000 });
    if (spawnSync("netsh", ["advfirewall", "firewall", "show", "rule", rule], { windowsHide: true }).status !== 0) fs.writeFileSync(path.join(root, ".fw_declined"), "declined");
  } catch (e) { log.warn("firewall", e.message); }
}

const engine = { root: null, managed: false, child: null, owned: false, python: null, state: "starting", msg: "", restarts: [], quitting: false, version: null };

async function startEngine() {
  const st0 = await status();
  if (st0 && st0.ok) { engine.state = "ready"; engine.owned = false; engine.version = st0.version; engine.msg = "Using the Marco that is already running"; log.info("reusing running Marco " + st0.version); return true; }
  const r = resolveEngineRoot(); engine.root = r.root; engine.managed = r.managed;
  if (r.managed) {
    try { seedPayload(r.root); } catch (e) { engine.state = "error"; engine.msg = "Could not unpack Marco: " + e.message; return false; }
    try { fs.mkdirSync(path.join(r.root, "updates"), { recursive: true }); fs.writeFileSync(path.join(r.root, "updates", "shortcuts.flag"), payloadVersion(r.root) || ""); } catch (e) { /* the app has its own shortcuts */ }
  }
  engine.python = engine.python || findPython();
  if (!engine.python) { engine.state = "error"; engine.msg = "No Python found (the bundled one is missing)."; return false; }
  ensureFirewall(r.root);
  return spawnEngine();
}

function spawnEngine() {
  const py = engine.python, root = engine.root;
  const env = Object.assign({}, process.env, { MARCO_NO_BROWSER: "1", [LEGACY.noBrowserEnv]: "1", PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1", MARCO_DESKTOP: app.getVersion() });
  // Put the chosen Python first on PATH: if Marco's own updater restarts it via Marco.bat, the bat finds the same Python.
  env.PATH = path.dirname(py.exe) + path.delimiter + (env.PATH || env.Path || "");
  if (IS_WIN) delete env.Path;
  const out = fs.openSync(path.join(LOG_DIR, "engine.log"), "a");
  fs.writeSync(out, "\n==== " + new Date().toISOString() + " starting Marco in " + root + " with " + py.exe + "\n");
  log.info("starting Marco", root, py.exe);
  const child = spawn(py.exe, ["run.py", "dashboard", "--port", String(PORT)], { cwd: root, env, windowsHide: true, stdio: ["ignore", out, out] });
  engine.child = child; engine.owned = true; engine.state = "starting"; engine.msg = "Starting Marco...";
  child.on("exit", (code) => { log.info("Marco exited", code); if (engine.child === child) engine.child = null; if (!engine.quitting) onEngineExit(code); });
  return waitReady(120);
}

async function waitReady(secs) {
  for (let i = 0; i < secs; i++) {
    const st = await status();
    if (st && st.ok) { engine.state = "ready"; engine.version = st.version; engine.msg = ""; refreshTray(); return true; }
    if (engine.owned && !engine.child && i > 3 && !updaterBusy()) break;
    await sleep(1000);
  }
  engine.state = "error"; engine.msg = "Marco did not start. Details are in " + path.join(LOG_DIR, "engine.log"); refreshTray();
  return false;
}

function updaterBusy() { const d = engine.root && readJSON(path.join(engine.root, "updates", "updater.lock"), null); return !!d && Date.now() / 1000 - (d.time || 0) < 900; }

async function onEngineExit(code) {
  // Marco's own updater stops it, swaps files, and starts the new version itself: wait for it and adopt it.
  engine.state = "starting"; engine.msg = "Marco is restarting (update?)"; refreshTray();
  for (let i = 0; i < 150; i++) { await sleep(1000); const st = await status(); if (st && st.ok) { engine.state = "ready"; engine.version = st.version; engine.msg = ""; log.info("Marco is back (" + st.version + ") - adopted"); refreshTray(); reloadWindows(); return; } if (i > 10 && !updaterBusy()) break; }
  const now = Date.now(); engine.restarts = engine.restarts.filter((t) => now - t < 600000);
  if (engine.restarts.length >= 3) { engine.state = "error"; engine.msg = "Marco keeps stopping. Details are in " + path.join(LOG_DIR, "engine.log"); refreshTray(); return; }
  engine.restarts.push(now);
  if (await spawnEngine()) reloadWindows();
}

async function stopEngine() {
  engine.quitting = true;
  if (!engine.owned || !engine.root) return;            // we didn't start it: leave the user's Marco running
  try { const tok = fs.readFileSync(path.join(engine.root, "updates", "quit.token"), "utf8").trim(); await getJSON(BASE + "/api/quit?token=" + encodeURIComponent(tok), 2000); } catch (e) { /* fall through */ }
  for (let i = 0; i < 20 && (await status()); i++) await sleep(250);
  if (engine.child) { try { if (IS_WIN) spawnSync("taskkill", ["/pid", String(engine.child.pid), "/T", "/F"], { windowsHide: true }); else engine.child.kill("SIGTERM"); } catch (e) { /* gone */ } }
}

// ------------------------------------------------------------------ windows
const wins = {};
const WIN_DEF = {
  command: { title: "Marco Command Center", url: "/command", fullscreen: true },
  charts: { title: "Marco Charts", url: "/charts", fullscreen: false },
  stream: { title: "Marco Stream", url: "/stream", fullscreen: false, stream: true },      // standalone 9:16 window
};
const STREAM_RATIO = 9 / 16;
// --sym=ETH on the command line opens that symbol; otherwise /stream reopens on the last one picked in the window.
let streamSym = ((process.argv.find((a) => /^--sym=/.test(a)) || "").slice(6).replace(/[^A-Za-z0-9.\-]/g, "").toUpperCase()) || "";
const winUrl = (key) => WIN_DEF[key].url + (key === "stream" && streamSym ? "?sym=" + encodeURIComponent(streamSym) : "");
function stateOf(key) { return (settings.windows || {})[key]; }
function saveState(key, w) {
  if (!w || w.isDestroyed()) return;
  const s = (settings.windows = settings.windows || {});
  const fullScreen = w.isFullScreen(), maximized = w.isMaximized();
  const prev = s[key] || {};
  const disp = screen.getDisplayMatching(w.getBounds());
  const a = disp.workArea, W = Math.min(1600, a.width), H = Math.min(940, a.height);
  const dflt = { x: a.x + Math.round((a.width - W) / 2), y: a.y + Math.round((a.height - H) / 2), width: W, height: H };
  const bounds = fullScreen || maximized ? prev.bounds || dflt : w.getBounds();
  s[key] = { bounds, fullScreen, maximized, displayId: disp.id };
  saveSettings();
}
function boundsVisible(b) { return !!b && screen.getAllDisplays().some((d) => { const a = d.workArea; return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y < a.y + a.height - 80 && b.y + b.height > a.y + 30; }); }

function loadingHTML(title) {
  return "data:text/html;charset=utf-8," + encodeURIComponent('<html><body style="margin:0;background:#0a0e14;color:#00ff88;font:16px Consolas,monospace;display:flex;align-items:center;justify-content:center;height:100vh"><div><div style="font-size:28px">' + title + '</div><div id="m" style="color:#7d8b99;margin-top:12px">Starting Marco...</div></div></body></html>');
}

function openWindow(key) {
  if (wins[key] && !wins[key].isDestroyed()) { const w = wins[key]; if (w.isMinimized()) w.restore(); w.show(); w.focus(); return w; }
  const def = WIN_DEF[key], st = stateOf(key);
  const prim = screen.getPrimaryDisplay().workArea;
  let b = st && boundsVisible(st.bounds) ? st.bounds : null;
  if (def.stream) {
    // 9:16, about 540x960 (smaller on a short screen), ratio kept even when restored from older saved bounds
    if (b) b = { ...b, width: Math.max(270, Math.round(b.height * STREAM_RATIO)), height: Math.max(480, b.height) };
    else { const H = Math.min(960, prim.height - 20), W = Math.round(H * STREAM_RATIO); b = { x: prim.x + prim.width - W - 40, y: prim.y + Math.round((prim.height - H) / 2), width: W, height: H }; }
  } else if (!b) { const W = Math.min(1600, prim.width), H = Math.min(940, prim.height); b = { x: prim.x + Math.round((prim.width - W) / 2) + (key === "charts" ? 40 : 0), y: prim.y + Math.round((prim.height - H) / 2), width: W, height: H }; }
  const w = new BrowserWindow({
    ...b, title: def.title, backgroundColor: "#0a0e14", icon: ASSET(IS_WIN ? "icon.ico" : "icon.png"), autoHideMenuBar: true, show: false,
    ...(def.stream ? { frame: false, minWidth: 270, minHeight: 480, maximizable: false, fullscreenable: false, thickFrame: true } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
      ...(def.stream ? { preload: path.join(__dirname, "preload-stream.js"), autoplayPolicy: "no-user-gesture-required" } : {}) },
  });
  wins[key] = w;
  if (def.stream) w.setAspectRatio(STREAM_RATIO);
  const full = def.stream ? false : st ? st.fullScreen : def.fullscreen;
  w.once("ready-to-show", () => { if (st && st.maximized && !full) w.maximize(); if (full) w.setFullScreen(true); w.show(); });
  let t; const deb = () => { clearTimeout(t); t = setTimeout(() => saveState(key, w), 400); };
  for (const ev of ["move", "resize", "enter-full-screen", "leave-full-screen", "maximize", "unmaximize"]) w.on(ev, deb);
  w.on("close", () => saveState(key, w));
  w.on("closed", () => { delete wins[key]; maybeHintTray(); });
  w.on("page-title-updated", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.origin === BASE && u.pathname === "/charts") { openWindow("charts"); return { action: "deny" }; }
      if (u.origin === BASE && u.pathname === "/command") { openWindow("command"); return { action: "deny" }; }
      if (u.origin === BASE && u.pathname === "/stream") { openWindow("stream"); return { action: "deny" }; }
      if (u.origin === BASE) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: "#0a0e14", icon: ASSET(IS_WIN ? "icon.ico" : "icon.png") } };
      if (u.protocol === "https:" || u.protocol === "http:") shell.openExternal(url);
    } catch (e) { /* ignore */ }
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(BASE)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  w.webContents.on("did-fail-load", (e, code, desc, url, isMain) => { if (isMain && url.startsWith(BASE)) setTimeout(() => !w.isDestroyed() && loadKey(key), 3000); });
  loadKey(key);
  return w;
}

function loadKey(key) {
  const w = wins[key]; if (!w || w.isDestroyed()) return;
  if (engine.state === "ready") w.loadURL(BASE + winUrl(key));
  else {
    w.loadURL(loadingHTML(WIN_DEF[key].title));
    const iv = setInterval(() => {
      if (w.isDestroyed()) return clearInterval(iv);
      if (engine.state === "ready") { clearInterval(iv); w.loadURL(BASE + winUrl(key)); }
      else w.webContents.executeJavaScript("document.getElementById('m')&&(document.getElementById('m').textContent=" + JSON.stringify(engine.msg || "Starting Marco...") + ")").catch(() => {});
    }, 1000);
  }
}
function reloadWindows() { for (const k of Object.keys(wins)) loadKey(k); }

let hinted = false;
function maybeHintTray() {
  if (hinted || settings.trayHintShown || Object.keys(wins).length || engine.quitting) return;
  hinted = true; settings.trayHintShown = true; saveSettings();
  if (tray && IS_WIN) tray.displayBalloon({ title: "Marco is still running", content: "Marco keeps running in the tray (bottom-right, by the clock) so your phone link keeps working. Right-click the M icon to open it or quit.", iconType: "info" });
}

// ------------------------------------------------------------------ stream window helpers (voice + title-bar buttons)
// The /stream page uses the browser's speechSynthesis first. If Windows gives Chromium no voices, the page calls speak() here, which
// reads the text with the Windows speech engine (System.Speech, the same voices as Narrator/Settings). Text goes in over stdin.
let speakProc = null;
function cancelSpeech() { if (speakProc) { try { speakProc.kill(); } catch (e) { /* already gone */ } speakProc = null; } }
const fromStream = (e) => !!wins.stream && !wins.stream.isDestroyed() && e.sender === wins.stream.webContents;
ipcMain.handle("marco:speak", (e, text) => new Promise((resolve) => {
  if (!fromStream(e) || !IS_WIN || !text) return resolve(false);
  cancelSpeech();
  const ps = "[Console]::InputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$s.Speak([Console]::In.ReadToEnd())";
  let p;
  try { p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] }); }
  catch (err) { log.warn("speech start failed: " + err.message); return resolve(false); }
  speakProc = p;
  p.on("error", (err) => { log.warn("speech error: " + err.message); if (speakProc === p) speakProc = null; resolve(false); });
  p.on("exit", (code) => { if (speakProc === p) speakProc = null; resolve(code === 0); });
  p.stdin.on("error", () => {});
  p.stdin.end(text, "utf8");
}));
ipcMain.handle("marco:cancel", (e) => { if (fromStream(e)) cancelSpeech(); return true; });
ipcMain.handle("marco:win", (e, action) => {
  if (!fromStream(e)) return false;
  const w = wins.stream;
  if (action === "pin") { const on = !w.isAlwaysOnTop(); w.setAlwaysOnTop(on, "floating"); return on; }
  if (action === "min") { w.minimize(); return true; }
  if (action === "close") { w.close(); return true; }
  return false;
});

// ------------------------------------------------------------------ tray + menu
let tray = null;
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: "Open Command Center", click: () => openWindow("command") },
    { label: "Open Charts", click: () => openWindow("charts") },
    { label: "Open Stream", click: () => openWindow("stream") },
    { type: "separator" },
    { label: "Check for updates", click: () => checkUpdates(true) },
    { label: "Marco " + (engine.version || "?") + " / app " + app.getVersion() + (engine.state !== "ready" ? " (" + engine.state + ")" : ""), enabled: false },
    { label: "Open logs folder", click: () => shell.openPath(LOG_DIR) },
    { label: "Open Marco engine folder", enabled: !!engine.root, click: () => engine.root && shell.openPath(engine.root) },
    { type: "separator" },
    { label: "Quit Marco", click: () => app.quit() },
  ]);
}
function refreshTray() { if (tray) { tray.setContextMenu(trayMenu()); tray.setToolTip("Marco " + (engine.version || "") + " - display only, never trades" + (engine.state !== "ready" ? " (" + engine.state + ")" : "")); } }
function appMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Marco", submenu: [
      { label: "Command Center", accelerator: "CmdOrCtrl+1", click: () => openWindow("command") },
      { label: "Charts", accelerator: "CmdOrCtrl+2", click: () => openWindow("charts") },
      { label: "Stream (9:16)", accelerator: "CmdOrCtrl+3", click: () => openWindow("stream") },
      { label: "Check for updates", click: () => checkUpdates(true) },
      { type: "separator" }, { label: "Quit", accelerator: "CmdOrCtrl+Q", click: () => app.quit() } ] },
    { label: "View", submenu: [ { role: "reload" }, { role: "forceReload" }, { role: "togglefullscreen", accelerator: "F11" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "toggleDevTools" } ] },
  ]));
}

// ------------------------------------------------------------------ app updates (GitHub Releases via electron-updater)
let updateState = { state: "idle", version: null, error: "" };
let manualCheck = false, promptShown = false;
function setupUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.on("checking-for-update", () => (updateState = { state: "checking" }));
  autoUpdater.on("update-not-available", (i) => {
    updateState = { state: "up-to-date", version: i && i.version };
    if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: "info", title: "Marco", message: "You're up to date.", detail: "App " + app.getVersion() + ", Marco engine " + (engine.version || "?") + ".\nMarco's engine updates itself separately, within the hour of each release." }); }
  });
  autoUpdater.on("update-available", (i) => { updateState = { state: "downloading", version: i.version }; log.info("update available " + i.version); if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: "info", title: "Marco", message: "Marco app " + i.version + " is downloading in the background.", detail: "You'll be asked to restart when it's ready." }); } });
  autoUpdater.on("download-progress", (p) => (updateState.progress = Math.round(p.percent)));
  autoUpdater.on("error", (e) => { updateState = { state: "error", error: String(e && e.message || e).slice(0, 200) }; log.warn("update error", updateState.error); if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: "warning", title: "Marco", message: "Couldn't check for updates right now.", detail: updateState.error }); } });
  autoUpdater.on("update-downloaded", async (i) => {
    updateState = { state: "downloaded", version: i.version }; log.info("update downloaded " + i.version);
    if (process.env.MARCO_TEST_AUTOINSTALL === "quit") { setTimeout(() => app.quit(), 1500); return; }      // test: plain quit must install it
    if (process.env.MARCO_TEST_AUTOINSTALL) { setTimeout(() => autoUpdater.quitAndInstall(true, true), 1500); return; }
    if (promptShown) return; promptShown = true;
    const r = await dialog.showMessageBox({ type: "info", buttons: ["Restart now", "Later"], defaultId: 0, cancelId: 1, title: "Marco update ready", message: "Marco app " + i.version + " is ready to install.", detail: "Restart now, or it installs by itself the next time you quit Marco." });
    if (r.response === 0) { await stopEngine(); autoUpdater.quitAndInstall(true, true); } else promptShown = false;
  });
  const check = () => autoUpdater.checkForUpdates().catch((e) => log.warn("check failed", e.message));
  setTimeout(check, 8000);
  setInterval(check, UPDATE_EVERY_MS);
}
function checkUpdates(manual) {
  manualCheck = !!manual;
  getJSON(BASE + "/api/update", 25000).then((r) => r && log.info("Marco engine update check: " + JSON.stringify(r)));   // nudges Marco's own updater too
  autoUpdater.checkForUpdates().catch((e) => { if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: "warning", title: "Marco", message: "Couldn't check for updates.", detail: String(e.message || e) }); } });
}

// ------------------------------------------------------------------ lifecycle
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|marco-desktop|Marco)\/\S+/g, "");
app.setAppUserModelId("com.mmrivera21.marco");
app.on("second-instance", (e, argv) => {
  const sym = ((argv.find((a) => /^--sym=/.test(a)) || "").slice(6).replace(/[^A-Za-z0-9.\-]/g, "").toUpperCase());
  if (argv.includes("--stream")) {
    if (sym && sym !== streamSym) { streamSym = sym; const w = wins.stream; if (w && !w.isDestroyed()) loadKey("stream"); }
    openWindow("stream");
  } else if (argv.includes("--charts")) openWindow("charts"); else { openWindow("command"); }
});
app.on("window-all-closed", () => { /* keep running in the tray */ });
let stopping = false;
app.on("before-quit", (e) => { if (stopping) return; e.preventDefault(); stopping = true; for (const k of Object.keys(wins)) saveState(k, wins[k]); stopEngine().finally(() => app.quit()); });   // app.quit (not app.exit) so electron-updater's install-on-quit hook runs

app.whenReady().then(async () => {
  appMenu();
  const img = nativeImage.createFromPath(ASSET(IS_WIN ? "icon.ico" : "tray.png"));
  tray = new Tray(IS_WIN ? img.resize({ width: 16, height: 16 }) : img);
  tray.on("double-click", () => openWindow("command"));
  tray.on("click", () => openWindow("command"));
  refreshTray();
  const chartsOnly = process.argv.includes("--charts"), streamOnly = process.argv.includes("--stream");
  if (streamOnly) openWindow("stream");                                  // "Marco Stream" shortcut: just the 9:16 window
  else if (!process.argv.includes("--hidden")) { if (!chartsOnly) openWindow("command"); openWindow("charts"); }
  startEngine().then(() => { refreshTray(); reloadWindows(); });
  setupUpdater();
  if (process.env.MARCO_SCREENSHOT_DIR) setTimeout(screenshots, Number(process.env.MARCO_SCREENSHOT_DELAY || 30000));
});

async function screenshots() {   // test hook only: saves PNGs of each window, then quits
  const d = process.env.MARCO_SCREENSHOT_DIR; fs.mkdirSync(d, { recursive: true });
  for (const k of Object.keys(wins)) { try { const img = await wins[k].webContents.capturePage(); fs.writeFileSync(path.join(d, k + ".png"), img.toPNG()); } catch (e) { log.warn("shot", e.message); } }
  writeJSON(path.join(d, "state.json"), { engine: { state: engine.state, owned: engine.owned, version: engine.version, root: engine.root, python: engine.python }, update: updateState, app: app.getVersion() });
  if (!process.env.MARCO_STAY) app.quit();
}
