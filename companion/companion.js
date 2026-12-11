// APC Companion: keeps every WoW account's Auction Price Capture data in sync with the APC cloud.
// - Finds WoW installs with APC by itself (Blizzard registry key, common folders, one level under each drive).
// - Every few seconds: reads each account's SavedVariables (own captures + prices heard in game, so it also
//   relays for addon-only players), uploads what is new, downloads the player's markets, and writes
//   NetworkPrices.lua (the addon loads it on /reload and answers other players' hellos from it).
// - Shows an app window (Edge app mode) with status, accounts, settings and activity.
// Env for tests: APC_COMPANION_HOME, APC_COMPANION_ROOTS (";" list of folders to scan instead of drives),
// APC_COMPANION_PORT, APC_CLOUD_URL, APC_COMPANION_RUN_KEY, APC_COMPANION_NO_REGISTRY=1.
// Normally started by the tray launcher "APC Companion.exe" (tray/Tray.cs), which sets APC_COMPANION_LAUNCHER.
const fs = require("node:fs/promises");
const fss = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { parseSnapshots, mergeSnapshots, networkLua, cloudClient, writeIfChanged } = require("../board.js");
const { page } = require("./page.js");

const VERSION = "1.0.1";   // build.ps1 reads this for the tray program and the zip name
const APP_ID = "apc-companion";
const defaultCloud = "https://apc-prices.apc-prices.workers.dev";
const home = process.env.APC_COMPANION_HOME || path.join(process.env.APPDATA || process.cwd(), "APC Companion");
const port = Number(process.env.APC_COMPANION_PORT || 8745);
const background = process.argv.includes("--background");
const noWindow = process.argv.includes("--no-window") || background;
const settingsFile = path.join(home, "settings.json");
const exists = file => fs.stat(file).then(() => true, () => false);

// ---------- settings ----------
const defaults = { cloudUrl: defaultCloud, relay: true, startWithWindows: false, extraFolders: [], disabledFolders: [] };
let settings = { ...defaults };
async function loadSettings() {
  await fs.mkdir(home, { recursive: true });
  const text = await fs.readFile(settingsFile, "utf8").catch(() => "");
  try { settings = { ...defaults, ...JSON.parse(text) }; } catch { settings = { ...defaults }; }
  if (process.env.APC_CLOUD_URL) settings.cloudUrl = process.env.APC_CLOUD_URL;
}
async function saveSettings() {
  const temporary = settingsFile + ".tmp";
  await fs.writeFile(temporary, JSON.stringify(settings, null, 2));
  await fs.rename(temporary, settingsFile);
}

// ---------- finding WoW ----------
function registryInstallPaths() {
  if (process.env.APC_COMPANION_NO_REGISTRY || process.platform !== "win32") return Promise.resolve([]);
  const keys = ["HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft",
    "HKLM\\SOFTWARE\\Blizzard Entertainment\\World of Warcraft"];
  return Promise.all(keys.map(key => new Promise(resolve => {
    execFile("reg", ["query", key, "/v", "InstallPath"], { windowsHide: true }, (error, stdout) => {
      const match = !error && stdout.match(/InstallPath\s+REG_SZ\s+(.+)/);
      resolve(match ? match[1].trim() : null);
    });
  }))).then(paths => paths.filter(Boolean));
}

async function childDirs(folder) {
  try { return (await fs.readdir(folder, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => path.join(folder, e.name)); }
  catch { return []; }
}

// A "game folder" is a flavor folder (_retail_, _classic_era_, _forever_, ...) with APC installed.
async function gameFoldersUnder(wowFolder) {
  const found = [];
  const candidates = [wowFolder, ...(await childDirs(wowFolder)).filter(d => /^_.+_$/.test(path.basename(d)))];
  for (const folder of candidates) {
    if (await exists(path.join(folder, "Interface", "AddOns", "AuctionPriceCapture"))) found.push(folder);
  }
  return found;
}

async function discover() {
  const wowFolders = new Set();
  const roots = process.env.APC_COMPANION_ROOTS ? process.env.APC_COMPANION_ROOTS.split(";").filter(Boolean)
    : "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(letter => letter + ":\\").filter(root => fss.existsSync(root));
  for (const root of roots) {
    for (const base of [root, path.join(root, "Program Files (x86)"), path.join(root, "Program Files"), path.join(root, "Games")]) {
      if (await exists(path.join(base, "World of Warcraft"))) wowFolders.add(path.join(base, "World of Warcraft"));
    }
    // One level down catches folders like "D:\Games\World of Warcraft".
    for (const dir of await childDirs(root)) {
      if (await exists(path.join(dir, "World of Warcraft"))) wowFolders.add(path.join(dir, "World of Warcraft"));
    }
  }
  for (const installPath of await registryInstallPaths()) {
    const normalized = installPath.replace(/[\\/]+$/, "");
    wowFolders.add(/^_.+_$/.test(path.basename(normalized)) ? path.dirname(normalized) : normalized);
  }
  const games = new Set();
  for (const wow of wowFolders) for (const game of await gameFoldersUnder(wow)) games.add(game);
  for (const extra of settings.extraFolders) {
    for (const game of [...await gameFoldersUnder(extra), ...(await exists(path.join(extra, "Interface", "AddOns", "AuctionPriceCapture")) ? [extra] : [])]) games.add(game);
  }
  return [...games].sort();
}

async function accountsOf(gameFolder) {
  const accounts = [];
  for (const dir of await childDirs(path.join(gameFolder, "WTF", "Account"))) {
    if (await exists(path.join(dir, "SavedVariables"))) {
      accounts.push({ name: path.basename(dir), savedFile: path.join(dir, "SavedVariables", "AuctionPriceCapture.lua") });
    }
  }
  return accounts;
}

// ---------- state shown in the window ----------
const state = {
  app: APP_ID, version: VERSION, startedAt: Date.now(), cloud: { ok: null, lastUpload: null, lastDownload: null,
    uploadedTotal: 0, error: null, markets: [] }, games: [], activity: [], update: null,
};
function log(text, kind = "info") {
  state.activity.unshift({ at: Date.now(), text, kind });
  state.activity.length = Math.min(state.activity.length, 60);
}

// ---------- sync ----------
let cloud = null, games = [];
async function rescan(reason) {
  const found = await discover();
  games = found.map(folder => ({ folder, enabled: !settings.disabledFolders.includes(folder), accounts: [] }));
  for (const game of games) game.accounts = await accountsOf(game.folder);
  const accountCount = games.reduce((n, g) => n + g.accounts.length, 0);
  log(found.length ? "Found " + found.length + " WoW folder" + (found.length > 1 ? "s" : "") + " with APC, " + accountCount + " account" + (accountCount === 1 ? "" : "s") + (reason ? " (" + reason + ")" : "")
    : "No WoW folder with Auction Price Capture found. Add your folder in Settings.", found.length ? "info" : "warn");
}

function relayFilter(text) {
  if (settings.relay) return text;
  const cut = text.indexOf("AuctionPriceCaptureReceived =");   // relay off: share only this PC's own captures
  return cut < 0 ? text : text.slice(0, cut);
}

async function syncOnce() {
  if (!cloud) return;
  const view = [];
  const allLocal = [];
  const perGame = [];
  for (const game of games) {
    const accountViews = [];
    const locals = [];
    for (const account of game.accounts) {
      const [text, info] = await Promise.all([fs.readFile(account.savedFile, "utf8").catch(() => ""), fs.stat(account.savedFile).catch(() => null)]);
      const local = parseSnapshots(game.enabled ? relayFilter(text) : "");
      locals.push(local);
      const markets = new Set(local.observations.map(o => o.market));
      accountViews.push({ name: account.name, savedAt: info ? info.mtimeMs : null, prices: local.observations.length, markets: [...markets] });
    }
    view.push({ folder: game.folder, enabled: game.enabled, accounts: accountViews });
    if (game.enabled) { allLocal.push(...locals); perGame.push({ game, locals }); }
  }
  state.games = view;
  try {
    const combined = mergeSnapshots(allLocal);
    const result = await cloud.sync(combined);
    if (result.uploaded) {
      state.cloud.lastUpload = Date.now();
      state.cloud.uploadedTotal += result.uploaded;
      log("Shared " + result.uploaded + " price" + (result.uploaded === 1 ? "" : "s") + " with the APC cloud", "up");
    }
    if (result.pulled) {
      state.cloud.lastDownload = Date.now();
      if (result.updatedMarkets) log("Downloaded new prices for " + result.updatedMarkets + " market" + (result.updatedMarkets === 1 ? "" : "s"), "down");
    }
    if (state.cloud.ok === false) log("Connected to the APC cloud again", "ok");
    state.cloud.ok = true;
    state.cloud.error = null;
    state.cloud.markets = cloud.markets();
  } catch (error) {
    const problem = friendly(error.cause?.code || error.code || error.message);
    if (state.cloud.ok !== false || state.cloud.error !== problem) log("Cannot reach the APC cloud (" + problem + "). Retrying.", "warn");
    state.cloud.ok = false;
    state.cloud.error = problem;
  }
  for (const { game, locals } of perGame) {
    const file = path.join(game.folder, "Interface", "AddOns", "AuctionPriceCapture", "NetworkPrices.lua");
    try { await writeIfChanged(file, networkLua(mergeSnapshots([...locals, cloud.feed()]))); }
    catch (error) { log("Could not write NetworkPrices.lua in " + game.folder + " (" + (error.code || error.message) + ")", "warn"); }
  }
}

// ---------- updates ----------
// The cloud names the newest version, its release page, its zip and the zip's SHA-256. "Install update"
// downloads the zip (only from this project's GitHub releases), checks the SHA-256, leaves it in
// <home>\update\ with pending.json, and exits with code 3. The tray launcher then checks the zip again,
// swaps the files (keeping the old ones until the new version starts) and starts the new version.
const releasePages = process.env.APC_COMPANION_UPDATE_PREFIX || "https://github.com/lizzardmike/apc-companion/releases/";
const updateDir = path.join(home, "update");
const UPDATE_EXIT = 3;
const newer = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdate() {
  try {
    const response = await fetch(settings.cloudUrl + "/v1/companion", { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    const info = await response.json();
    if (!(info.latest && /^\d+\.\d+\.\d+$/.test(info.latest) && newer(info.latest, VERSION))) { state.update = null; return; }
    const previous = state.update;
    if (previous && (previous.status === "downloading" || previous.status === "installing")) return;   // busy with it
    const installable = typeof info.zip === "string" && info.zip.startsWith(releasePages + "download/")
      && typeof info.sha256 === "string" && /^[0-9a-f]{64}$/i.test(info.sha256);
    const same = previous && previous.latest === info.latest;
    state.update = { latest: info.latest, url: typeof info.url === "string" && info.url.startsWith(releasePages) ? info.url : "",
      installable, status: same ? previous.status : null, reason: same ? previous.reason : null };
    update = installable ? { zip: info.zip, sha256: info.sha256.toLowerCase() } : null;
    if (!same) log("APC Companion " + info.latest + " is available", "info");
  } catch { /* offline: try again later */ }
}
let update = null;
async function installUpdate() {
  const wanted = state.update;
  if (!wanted || !wanted.installable || !update) return { ok: false, reason: "No update to install." };
  if (wanted.status === "downloading" || wanted.status === "installing") return { ok: true };
  if (!process.env.APC_COMPANION_LAUNCHER) return { ok: false, reason: "Start APC Companion.exe to install updates." };
  wanted.status = "downloading"; wanted.reason = null;
  log("Downloading APC Companion " + wanted.latest);
  try {
    const response = await fetch(update.zip, { signal: AbortSignal.timeout(10 * 60000) });
    if (!response.ok) throw new Error("download failed (HTTP " + response.status + ")");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 300 * 1024 * 1024) throw new Error("download is too large");
    const sha256 = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== update.sha256) throw new Error("the download does not match its fingerprint, so it was not installed");
    await fs.rm(updateDir, { recursive: true, force: true });
    await fs.mkdir(updateDir, { recursive: true });
    const zipFile = path.join(updateDir, "APC-Companion-" + wanted.latest + ".zip");
    await fs.writeFile(zipFile, bytes);
    await fs.writeFile(path.join(updateDir, "pending.json"), JSON.stringify({ version: wanted.latest, zip: zipFile, sha256 }));
    wanted.status = "installing";
    log("Installing APC Companion " + wanted.latest + ": the companion restarts in a moment", "ok");
    setTimeout(() => process.exit(UPDATE_EXIT), 1500);
    return { ok: true };
  } catch (error) {
    wanted.status = "failed";
    wanted.reason = friendly(error.cause?.code || error.code || error.message);
    log("Update failed: " + wanted.reason + ". Still running " + VERSION + ".", "warn");
    return { ok: false, reason: wanted.reason };
  }
}
// Plain words instead of raw network error codes.
function friendly(problem) {
  const words = { ECONNREFUSED: "no connection", ENOTFOUND: "no internet connection", EAI_AGAIN: "no internet connection",
    ETIMEDOUT: "the connection timed out", ECONNRESET: "the connection was interrupted", UND_ERR_CONNECT_TIMEOUT: "the connection timed out",
    TimeoutError: "the connection timed out", "fetch failed": "no connection" };
  return words[problem] || String(problem);
}
function openInBrowser(url) {
  if (!/^https:\/\//.test(url)) return;
  spawn("explorer.exe", [url], { detached: true, stdio: "ignore" }).unref();
}

// ---------- start with Windows ----------
// Windows' own per-user startup list (shows in Task Manager > Startup, where the player can also turn it off).
// It starts the tray launcher ("APC Companion.exe"), whose path the launcher passes in APC_COMPANION_LAUNCHER.
const runKey = process.env.APC_COMPANION_RUN_KEY || "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
function reg(args) {
  return new Promise((resolve, reject) => execFile("reg", args, { windowsHide: true }, error => error ? reject(error) : resolve()));
}
async function setStartWithWindows(on) {
  if (!on) return reg(["delete", runKey, "/v", "APC Companion", "/f"]).catch(() => {});
  const launcher = process.env.APC_COMPANION_LAUNCHER;
  if (!launcher) throw new Error("start APC Companion.exe to use this");
  return reg(["add", runKey, "/v", "APC Companion", "/t", "REG_SZ", "/d", '"' + launcher + '" --background', "/f"]);
}

// ---------- logo ----------
let logo = null;
async function logoBytes() {
  if (logo) return logo;
  try { logo = Buffer.from(require("./assets.js").logo, "base64"); }
  catch { logo = await fs.readFile(path.join(__dirname, "..", "..", "..", "outputs", "APC-Logo-400.png")).catch(() => Buffer.alloc(0)); }
  return logo;
}

// ---------- window ----------
function openWindow() {
  const url = "http://127.0.0.1:" + port + "/";
  const edges = [path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe")];
  const edge = edges.find(file => fss.existsSync(file));
  if (edge) {
    // No "Translate this page?" prompt: the window is the app's own English UI.
    spawn(edge, ["--app=" + url, "--window-size=1040,720", "--disable-features=Translate,msTranslate", "--user-data-dir=" + path.join(home, "window")],
      { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
}

// ---------- server ----------
function readBody(request) {
  return new Promise(resolve => {
    let text = "";
    request.on("data", chunk => { text += chunk; if (text.length > 16384) request.destroy(); });
    request.on("end", () => { try { resolve(JSON.parse(text || "{}")); } catch { resolve({}); } });
  });
}

async function handle(request, response) {
  const url = new URL(request.url, "http://localhost");
  const send = (status, body, type = "application/json") =>
    response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(type === "application/json" ? JSON.stringify(body) : body);
  // Only this PC: refuse requests that came from another site in the browser.
  const origin = request.headers.origin;
  if (request.method === "POST" && origin && origin !== "http://127.0.0.1:" + port) return send(403, { ok: false });
  if (request.method === "GET" && url.pathname === "/") return send(200, page, "text/html; charset=utf-8");
  if (request.method === "GET" && url.pathname === "/logo.png") {
    return response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400" }).end(await logoBytes());
  }
  if (request.method === "GET" && url.pathname === "/api/state") return send(200, { ...state, settings });
  if (request.method === "POST" && url.pathname === "/api/settings") {
    const body = await readBody(request);
    if (typeof body.relay === "boolean" && body.relay !== settings.relay) {
      settings.relay = body.relay;
      log(body.relay ? "Relay on: prices heard in game are shared too" : "Relay off: only your own scans are shared");
    }
    if (typeof body.startWithWindows === "boolean" && body.startWithWindows !== settings.startWithWindows) {
      try {
        await setStartWithWindows(body.startWithWindows);
        settings.startWithWindows = body.startWithWindows;
        log(body.startWithWindows ? "Will start with Windows" : "Will not start with Windows");
      } catch (error) { log("Could not change start with Windows (" + error.message + ")", "warn"); }
    }
    if (typeof body.folder === "string" && typeof body.enabled === "boolean") {
      settings.disabledFolders = settings.disabledFolders.filter(f => f !== body.folder);
      if (!body.enabled) settings.disabledFolders.push(body.folder);
      const game = games.find(g => g.folder === body.folder);
      if (game) game.enabled = body.enabled;
      log((body.enabled ? "Syncing " : "Paused ") + body.folder);
    }
    await saveSettings();
    return send(200, { ok: true });
  }
  if (request.method === "POST" && url.pathname === "/api/folder") {
    const body = await readBody(request);
    const folder = typeof body.path === "string" ? body.path.trim().replace(/^"|"$/g, "") : "";
    if (!folder || !(await exists(folder))) return send(400, { ok: false, reason: "That folder does not exist." });
    // Keep the folder only if APC is really in it (or in a flavor folder like _classic_era_ under it).
    const hasApc = (await gameFoldersUnder(folder)).length > 0 || await exists(path.join(folder, "Interface", "AddOns", "AuctionPriceCapture"));
    if (!hasApc) return send(400, { ok: false, reason: "No Auction Price Capture install found in that folder." });
    if (!settings.extraFolders.includes(folder)) settings.extraFolders.push(folder);
    await saveSettings();
    await rescan("folder added");
    return send(200, { ok: true });
  }
  if (request.method === "POST" && url.pathname === "/api/update") {
    const result = await installUpdate();
    return send(result.ok ? 200 : 400, result);
  }
  if (request.method === "POST" && url.pathname === "/api/open-release") {
    if (state.update && state.update.url) openInBrowser(state.update.url);
    return send(200, { ok: true });
  }
  if (request.method === "POST" && url.pathname === "/api/rescan") { await rescan("rescan"); return send(200, { ok: true }); }
  if (request.method === "POST" && url.pathname === "/api/quit") {
    send(200, { ok: true });
    log("Companion closed");
    setTimeout(() => process.exit(0), 200);
    return;
  }
  send(404, { ok: false });
}

async function alreadyRunning() {
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/api/state", { signal: AbortSignal.timeout(1500) });
    return (await response.json()).app === APP_ID;
  } catch { return false; }
}

async function main() {
  if (await alreadyRunning()) {   // second launch: just show the window of the running companion
    if (!noWindow) openWindow();
    return;
  }
  await loadSettings();
  const key = path.join(home, "install-key");
  cloud = cloudClient(settings.cloudUrl.replace(/\/+$/, ""), key, Number(process.env.APC_CLOUD_PULL_MS || 60000));
  log("APC Companion " + VERSION + " started");
  await rescan();
  const server = http.createServer((request, response) => handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500).end();
  }));
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  console.log("http://127.0.0.1:" + port);
  const loop = async () => {
    try { await syncOnce(); } finally { setTimeout(loop, 3000); }
  };
  loop();
  setInterval(() => rescan("periodic check").catch(() => {}), 10 * 60000);
  checkUpdate();
  setInterval(checkUpdate, Number(process.env.APC_COMPANION_UPDATE_MS || 3 * 3600000));
  if (!noWindow) openWindow();
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
