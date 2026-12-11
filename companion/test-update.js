// End-to-end test of the companion's self-update, with the real tray program and engine.
//   node companion\test-update.js "<built APC Companion folder (old version)>" "<zip of a newer test build>" <newer version>
// Make the newer test build with: build.ps1 -Node <node.exe> -Dev -Version 1.0.2 -Out <scratch folder>
// Runs in a scratch copy with a fake WoW folder and a local test cloud; uses port 8745 (no companion may be running).
// Phases: zip outside the project's releases is not offered; wrong fingerprint is refused by the engine;
// an incomplete zip is refused by the tray (old version keeps running); a good zip updates in place and keeps settings.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fss = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { start } = require("../cloud/service.js");

const [source, newZip, newVersion] = process.argv.slice(2);
if (!source || !newZip || !newVersion) { console.error("usage: test-update.js <old build folder> <new zip> <new version>"); process.exit(2); }
const base = "http://127.0.0.1:8745";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const local = { method: "POST", headers: { "Content-Type": "application/json", Origin: base } };
async function state() {
  try { return await (await fetch(base + "/api/state", { signal: AbortSignal.timeout(1500) })).json(); } catch { return null; }
}
async function until(what, test, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const s = await state();
    if (s && test(s)) return s;
    if (Date.now() > end) throw new Error("timed out waiting for " + what + (s ? " (version " + s.version + ", update " + JSON.stringify(s.update) + ")" : " (companion not answering)"));
    await sleep(500);
  }
}
const postJson = async (route, body) => {
  const response = await fetch(base + route, { ...local, body: JSON.stringify(body || {}) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

async function main() {
  if (await state()) throw new Error("a companion is already running on 8745: quit it first");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "apc-update-test-"));
  const install = path.join(scratch, "install", "APC Companion");
  await fs.cp(source, install, { recursive: true });
  const exe = path.join(install, "APC Companion.exe");
  const home = path.join(scratch, "home");
  // Fake WoW folder with one test price.
  const game = path.join(scratch, "drive", "World of Warcraft", "_forever_");
  await fs.mkdir(path.join(game, "Interface", "AddOns", "AuctionPriceCapture"), { recursive: true });
  await fs.mkdir(path.join(game, "WTF", "Account", "TEST#1", "SavedVariables"), { recursive: true });
  await fs.writeFile(path.join(game, "WTF", "Account", "TEST#1", "SavedVariables", "AuctionPriceCapture.lua"),
    'AuctionPriceCaptureSnapshots = {\n["3/ApcTest/Horde"] = {\n[14047] = "777,7,' + Math.floor(Date.now() / 1000) + '",\n},\n}\n');

  // Release downloads: the good zip and an incomplete one (only the tray program, no engine).
  const good = await fs.readFile(newZip);
  const brokenDir = path.join(scratch, "broken", "APC Companion");
  await fs.mkdir(brokenDir, { recursive: true });
  await fs.copyFile(exe, path.join(brokenDir, "APC Companion.exe"));
  const brokenZip = path.join(scratch, "broken.zip");
  execFileSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${brokenDir}' -DestinationPath '${brokenZip}'`]);
  const broken = await fs.readFile(brokenZip);
  const files = { ["/lizzardmike/apc-companion/releases/download/v" + newVersion + "/good.zip"]: good,
    ["/lizzardmike/apc-companion/releases/download/v" + newVersion + "/broken.zip"]: broken };
  const releases = http.createServer((request, response) => {
    const body = files[request.url];
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": body.length }).end(body);
  });
  await new Promise(resolve => releases.listen(18761, "127.0.0.1", resolve));
  const prefix = "http://127.0.0.1:18761/lizzardmike/apc-companion/releases/";
  const cloud = await start({ port: 18762, dataFile: path.join(scratch, "cloud.json"), publishMs: 2000 });
  const announce = (zip, sha256) => Object.assign(process.env, { APC_COMPANION_LATEST: newVersion,
    APC_COMPANION_URL: prefix + "tag/v" + newVersion, APC_COMPANION_ZIP: zip, APC_COMPANION_SHA256: sha256 });

  const env = { ...process.env, APC_COMPANION_HOME: home, APC_COMPANION_ROOTS: path.join(scratch, "drive"),
    APC_COMPANION_NO_REGISTRY: "1", APC_CLOUD_URL: "http://127.0.0.1:18762", APC_COMPANION_RUN_KEY: "HKCU\\Software\\APCCompanionUpdateTest",
    APC_CLOUD_PULL_MS: "3000", APC_COMPANION_UPDATE_PREFIX: prefix, APC_COMPANION_UPDATE_MS: "1000" };
  let ok = false;
  try {
    // 1. A zip outside the project's releases is never offered.
    announce("https://example.com/APC-Companion.zip", sha(good));
    spawn(exe, ["--background"], { env, stdio: "ignore", detached: true }).unref();
    const first = await until("update notice", s => s.update && s.update.latest === newVersion);
    assert.equal(first.update.installable, false, "foreign zip address is not installable");
    assert.equal((await postJson("/api/update")).status, 400, "install refused without an allowed zip");
    console.log("1 foreign address: not offered, ok");

    // 2. Wrong fingerprint: the engine downloads, refuses, keeps running.
    announce(prefix + "download/v" + newVersion + "/good.zip", "0".repeat(64));
    await until("installable update", s => s.update && s.update.installable);
    await postJson("/api/settings", { relay: false });   // checked again after the update
    const refused = await postJson("/api/update");
    assert.equal(refused.status, 400);
    assert.match(refused.body.reason, /fingerprint/);
    const still = await state();
    assert.equal(still.version, first.version, "still the old version");
    assert.equal(still.update.status, "failed");
    console.log("2 wrong fingerprint: refused (" + refused.body.reason + "), still " + still.version + ", ok");

    // 3. Incomplete zip with a matching fingerprint: the tray refuses it and restarts the old engine.
    announce(prefix + "download/v" + newVersion + "/broken.zip", sha(broken));
    await sleep(2500);
    const before = await state();
    assert.equal((await postJson("/api/update")).status, 200, "engine accepts a matching download");
    const restarted = await until("old engine back after the tray refused the zip", s => s.startedAt > before.startedAt, 30000);
    assert.equal(restarted.version, first.version, "old version kept after a broken update");
    const log = await fs.readFile(path.join(home, "engine.log"), "utf8");
    assert.match(log, /update failed: the update is incomplete/);
    assert.ok(!fss.existsSync(exe + ".old"), "no leftover backup after the rollback");
    console.log("3 incomplete zip: tray refused, rolled back, still " + restarted.version + ", ok");

    // 4. Good zip: installs, restarts as the new version, keeps the settings, cleans up.
    announce(prefix + "download/v" + newVersion + "/good.zip", sha(good));
    await sleep(2500);
    const t0 = Date.now();
    assert.equal((await postJson("/api/update")).status, 200);
    const updated = await until("new version running", s => s.version === newVersion, 90000);
    console.log("4 good zip: running " + updated.version + " after " + ((Date.now() - t0) / 1000).toFixed(1) + " s");
    assert.equal(updated.settings.relay, false, "settings kept");
    const productVersion = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${exe}').VersionInfo.ProductVersion`]).toString().trim();
    assert.equal(productVersion, newVersion, "tray program replaced");
    await sleep(17000);   // the new tray removes the .old files at start and again after 15 s
    const leftovers = (await fs.readdir(install, { recursive: true })).filter(f => f.endsWith(".old"));
    assert.deepEqual(leftovers, [], "old files removed");
    assert.ok(!fss.existsSync(path.join(home, "update")), "download folder removed");
    const trays = execFileSync("powershell", ["-NoProfile", "-Command",
      `@(Get-CimInstance Win32_Process -Filter "Name='APC Companion.exe'" | ? { $_.ExecutablePath -eq '${exe}' }).Count`]).toString().trim();
    assert.equal(trays, "1", "exactly one tray program running");
    assert.equal((await state()).update, null, "no update notice once current");
    console.log("4 settings kept, program replaced, old files removed, one copy running, notice gone, ok");
    ok = true;
  } finally {
    await postJson("/api/quit").catch(() => {});
    await sleep(4000);
    releases.close();
    releases.closeAllConnections();
    cloud.server.closeAllConnections();
    await Promise.race([cloud.close(), sleep(2000)]);
    try { execFileSync("reg", ["delete", "HKCU\\Software\\APCCompanionUpdateTest", "/f"], { stdio: "ignore" }); } catch { }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
  console.log(ok ? "all update tests passed" : "update tests failed");
  process.exit(ok ? 0 : 1);
}
main().catch(error => { console.error(error); process.exit(1); });
