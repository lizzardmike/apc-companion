// Tests APC Companion against a FAKE WoW folder (copy of real SavedVariables) and the LOCAL test service.
// Usage: node companion/test-companion.js <SavedVariables file to copy> [built "dist\APC Companion" folder]
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { start } = require("../cloud/service.js");

const [source, engineExe] = process.argv.slice(2);
const port = 18745;
const testRunKey = "HKCU\\Software\\APCCompanionTest\\Run";

(async () => {
  if (!source) throw new Error("Pass a SavedVariables file to copy.");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "apc-companion-test-"));
  const children = [];
  const service = await start({ port: 0, publishMs: 300 });
  try {
    const now = Math.floor(Date.now() / 1000);
    const game = path.join(root, "Games", "wow test", "World of Warcraft", "_forever_");
    const addon = path.join(game, "Interface", "AddOns", "AuctionPriceCapture");
    await fs.mkdir(addon, { recursive: true });
    const acc1 = path.join(game, "WTF", "Account", "111#1", "SavedVariables");
    const acc2 = path.join(game, "WTF", "Account", "222#1", "SavedVariables");
    await fs.mkdir(acc1, { recursive: true });
    await fs.mkdir(acc2, { recursive: true });
    const copy = (await fs.readFile(source, "utf8")).replace(/"(\d+),(\d+),(\d+)"/g, (_, p, q) => '"' + p + "," + q + "," + (now - 120) + '"');
    await fs.writeFile(path.join(acc1, "AuctionPriceCapture.lua"), copy);
    // Another player (not this PC) already shared Guardian Stone in the same market.
    const other = await (await fetch(service.url + "/v1/prices", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "a".repeat(32), observations: [{ market: "3/PvP/Horde", itemId: 12809, unitCopper: 7777, quantity: 3, observedAt: now - 30 }] }) })).json();
    assert.equal(other.updated, 1);

    const env = { ...process.env, APC_COMPANION_HOME: path.join(root, "home"), APC_COMPANION_ROOTS: path.join(root, "Games"),
      APC_COMPANION_PORT: String(port), APC_CLOUD_URL: service.url, APC_CLOUD_PULL_MS: "500", APC_COMPANION_NO_REGISTRY: "1",
      APC_COMPANION_RUN_KEY: testRunKey, APC_COMPANION_LAUNCHER: path.join(root, "APC Companion.exe") };
    // engineExe here = a built "dist\APC Companion" folder: test its own node.exe and app files.
    const command = engineExe ? [path.join(engineExe, "engine", "node.exe"), [path.join(engineExe, "app", "companion", "companion.js"), "--no-window"]]
      : [process.execPath, [path.join(__dirname, "companion.js"), "--no-window"]];
    const child = spawn(command[0], command[1], { env, stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    await new Promise((resolve, reject) => { child.stdout.once("data", resolve); child.once("exit", code => reject(new Error("companion exited " + code))); });
    const base = "http://127.0.0.1:" + port;
    const state = async () => (await fetch(base + "/api/state")).json();
    const begin = performance.now();
    const networkFile = path.join(addon, "NetworkPrices.lua");
    let text = "";
    while (performance.now() - begin < 15000) {
      text = await fs.readFile(networkFile, "utf8").catch(() => "");
      if (text.includes("[12809] = \"7777,3,")) break;
      await delay(200);
    }
    assert(text.includes("[12809] = \"7777,3,"), "NetworkPrices.lua got the other player's price");
    const s = await state();
    assert.equal(s.games.length, 1, "found the fake WoW folder one level under the root");
    assert.equal(s.games[0].accounts.length, 2, "both accounts listed");
    assert(s.cloud.ok && s.cloud.uploadedTotal > 0, "uploaded this PC's prices");
    const health = await (await fetch(service.url + "/v1/health")).json();
    console.log("sync: found 1 folder, 2 accounts; uploaded " + s.cloud.uploadedTotal + "; service holds " + health.prices
      + "; other player's price in NetworkPrices.lua after " + Math.round(performance.now() - begin) + " ms");
    const png = await fetch(base + "/logo.png");
    assert.equal(png.headers.get("content-type"), "image/png");
    assert((await png.arrayBuffer()).byteLength > 1000, "logo served");
    const html = await (await fetch(base + "/")).text();
    assert(html.includes("APC Companion") && html.includes("What is shared"));
    const foreign = await fetch(base + "/api/settings", { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(foreign.status, 403, "other websites cannot change settings");
    const local = { method: "POST", headers: { Origin: base, "Content-Type": "application/json" } };
    await fetch(base + "/api/settings", { ...local, body: JSON.stringify({ startWithWindows: true }) });
    const query = () => { try { return execFileSync("reg", ["query", testRunKey, "/v", "APC Companion"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };
    assert(query().includes("APC Companion.exe\" --background"), "start with Windows writes the Run entry");
    await fetch(base + "/api/settings", { ...local, body: JSON.stringify({ startWithWindows: false }) });
    assert.equal(query(), "", "and removes it");
    await fetch(base + "/api/settings", { ...local, body: JSON.stringify({ relay: false }) });
    const saved = JSON.parse(await fs.readFile(path.join(root, "home", "settings.json"), "utf8"));
    assert.equal(saved.relay, false);
    console.log("ui: page, logo, settings (relay, start with Windows via Run key), foreign-origin block: ok");
    // A second launch while it runs does not start a second copy.
    const second = spawn(command[0], command[1], { env, stdio: "ignore" });
    const code = await new Promise(resolve => second.once("exit", resolve));
    assert.equal(code, 0, "second launch exits");
    await fetch(base + "/api/quit", local);
    await new Promise(resolve => child.once("exit", resolve));
    console.log("single instance and quit: ok");
    console.log("all companion tests passed");
  } finally {
    for (const c of children) c.kill();
    try { execFileSync("reg", ["delete", "HKCU\\Software\\APCCompanionTest", "/f"], { stdio: "ignore" }); } catch {}
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
