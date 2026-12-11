// The APC Companion window (served on 127.0.0.1 and shown in an Edge app window).
// Colors follow the APC logo: deep navy, gold, light blue accents, green for "up".
exports.page = String.raw`<!DOCTYPE html>
<html lang="en" translate="no" class="notranslate">
<head>
<meta charset="utf-8">
<meta name="google" content="notranslate">
<title>APC Companion</title>
<link rel="icon" href="/logo.png">
<style>
  :root {
    --bg: #12111f; --panel: #1b1a2e; --panel2: #232238; --line: #2f2d4a; --text: #ece9f7; --muted: #9c98b8;
    --gold: #e8b54a; --gold2: #f6d27a; --blue: #5cc4f0; --green: #3ecf8e; --red: #ef6b6b; --purple: #4a2a6e;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text);
    font: 14px/1.45 "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  body { display: grid; grid-template-rows: auto 1fr auto; overflow: hidden; user-select: none; }
  header { display: flex; align-items: center; gap: 14px; padding: 14px 22px;
    background: linear-gradient(180deg, #1e1c36, #161528); border-bottom: 1px solid var(--line); }
  header img { width: 44px; height: 44px; border-radius: 10px; box-shadow: 0 0 0 1px #3a3360, 0 4px 14px #0008; }
  .title { font-size: 18px; font-weight: 600; letter-spacing: .2px; }
  .title small { display: block; font-size: 12px; font-weight: 400; color: var(--muted); }
  .spacer { flex: 1; }
  .pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px;
    background: var(--panel2); border: 1px solid var(--line); font-size: 13px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); }
  .ok .dot { background: var(--green); box-shadow: 0 0 8px var(--green); }
  .bad .dot { background: var(--red); box-shadow: 0 0 8px var(--red); }
  main { overflow: auto; padding: 18px 22px; display: flex; flex-direction: column; gap: 16px; min-height: 0; }
  main > * { flex: none; }
  .banner { display: none; align-items: center; gap: 12px; padding: 10px 14px; border-radius: 10px; background: #3a2c10; border: 1px solid #6b5220; color: var(--gold2); }
  .banner span { flex: 1; }
  .banner a { color: var(--gold2); cursor: pointer; text-decoration: underline; }
  .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
  .card h3 { margin: 0 0 6px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .8px; color: var(--muted); }
  .big { font-size: 24px; font-weight: 600; }
  .sub { color: var(--muted); font-size: 12.5px; }
  .gold { color: var(--gold); } .green { color: var(--green); } .blue { color: var(--blue); } .red { color: var(--red); }
  section { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
  section > h2 { margin: 0; padding: 12px 16px; font-size: 14px; font-weight: 600; border-bottom: 1px solid var(--line);
    display: flex; align-items: center; gap: 10px; }
  section > h2 .sub { font-weight: 400; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 9px 16px; border-bottom: 1px solid #26243d; white-space: nowrap; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; background: #17162a; }
  tr:last-child td { border-bottom: 0; }
  td:nth-child(2) { white-space: normal; line-height: 1.9; }
  td.path { max-width: 200px; overflow: hidden; text-overflow: ellipsis; color: var(--muted); }
  .tag { display: inline-block; padding: 1px 8px; border-radius: 6px; background: #2a2846; color: var(--blue); font-size: 12px; margin-right: 4px; }
  .two { display: grid; grid-template-columns: 1.1fr 1fr; gap: 16px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 16px; border-bottom: 1px solid #26243d; }
  .row:last-child { border-bottom: 0; }
  .row b { font-weight: 600; } .row .sub { display: block; }
  .switch { position: relative; width: 42px; height: 24px; flex: none; }
  .switch input { display: none; }
  .switch span { position: absolute; inset: 0; border-radius: 999px; background: #3a3858; transition: .2s; cursor: pointer; }
  .switch span::after { content: ""; position: absolute; left: 3px; top: 3px; width: 18px; height: 18px; border-radius: 50%; background: #d9d6ea; transition: .2s; }
  .switch input:checked + span { background: var(--gold); }
  .switch input:checked + span::after { left: 21px; background: #1b1a2e; }
  .log { max-height: 236px; overflow: auto; }
  .log div { display: grid; grid-template-columns: 64px 18px 1fr; gap: 6px; padding: 7px 16px; border-bottom: 1px solid #23213a; font-size: 13px; }
  .log time { color: var(--muted); font-variant-numeric: tabular-nums; }
  .privacy { padding: 12px 16px; color: var(--muted); font-size: 13px; }
  .privacy ul { margin: 6px 0 0; padding-left: 18px; }
  footer { display: flex; gap: 10px; align-items: center; padding: 12px 22px; border-top: 1px solid var(--line); background: #151426; }
  button { font: inherit; color: var(--text); background: var(--panel2); border: 1px solid #3a3858; border-radius: 8px; padding: 7px 14px; cursor: pointer; }
  button:hover { border-color: var(--gold); }
  button.primary { background: linear-gradient(180deg, #f0c25a, #d49b2c); color: #241a05; border-color: #e8b54a; font-weight: 600; }
  input[type=text] { font: inherit; color: var(--text); background: #141327; border: 1px solid #3a3858; border-radius: 8px; padding: 7px 10px; width: 360px; }
  .empty { padding: 18px 16px; color: var(--muted); }
</style>
</head>
<body>
<header>
  <img src="/logo.png" alt="">
  <div class="title">APC Companion<small>Auction Price Capture · shared prices for your markets</small></div>
  <div class="spacer"></div>
  <div class="pill" id="status"><span class="dot"></span><span id="statusText">Starting…</span></div>
</header>
<main>
  <div class="banner" id="update"><span id="updateText"></span><a id="updateNotes">What's new</a><button class="primary" id="updateInstall">Install update</button></div>
  <div class="cards">
    <div class="card"><h3>APC cloud</h3><div class="big" id="cloudState">…</div><div class="sub" id="cloudSub"></div></div>
    <div class="card"><h3>You shared</h3><div class="big gold" id="shared">0</div><div class="sub" id="sharedSub">prices since start</div></div>
    <div class="card"><h3>Network prices</h3><div class="big blue" id="network">0</div><div class="sub" id="networkSub">in your markets</div></div>
    <div class="card"><h3>Last download</h3><div class="big" id="down">–</div><div class="sub">new prices load in game on /reload</div></div>
  </div>
  <section>
    <h2>WoW accounts <span class="sub" id="accountsSub"></span></h2>
    <div id="accounts"></div>
  </section>
  <div class="two">
    <section>
      <h2>Settings</h2>
      <div class="row"><div><b>Start with Windows</b><span class="sub">Opens quietly in the tray when you log in to Windows.</span></div>
        <label class="switch"><input type="checkbox" id="startWithWindows"><span></span></label></div>
      <div class="row"><div><b>Relay prices from other players</b><span class="sub">Also shares prices your addon heard in game, so players without the companion reach the cloud.</span></div>
        <label class="switch"><input type="checkbox" id="relay"><span></span></label></div>
      <div class="row"><div><b>WoW folder missing?</b><span class="sub">Paste the folder that contains World of Warcraft.</span></div></div>
      <div class="row" style="justify-content:flex-start"><input type="text" id="folder" placeholder="E:\Games\World of Warcraft"><button id="addFolder">Add</button></div>
      <div class="privacy"><b style="color:var(--text)">What is shared</b>
        <ul><li>Item, market (region, realm, faction), price, quantity and the time it was seen.</li>
        <li>Never your account, character or guild names. Your PC is identified only by a random key.</li></ul></div>
    </section>
    <section>
      <h2>Activity</h2>
      <div class="log" id="log"></div>
    </section>
  </div>
</main>
<footer>
  <button class="primary" id="rescan">Find WoW again</button>
  <span class="sub" id="version"></span>
  <div class="spacer"></div>
  <span class="sub">Closing this window keeps syncing in the tray.</span>
</footer>
<script>
const $ = id => document.getElementById(id);
const ago = t => { if (!t) return "never"; const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? s + " s ago" : s < 3600 ? Math.floor(s / 60) + " min ago" : Math.floor(s / 3600) + " h ago"; };
const clock = t => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const market = m => {
  const [region, realm, faction] = m.split("/");
  const where = { 1: "US", 2: "KR", 3: "EU", 4: "TW", 5: "CN" }[region] || "Region " + region;
  return esc(where + " · " + (realm || "unknown realm") + " · " + (faction || ""));
};
let busy = false, firstVersion = null;
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  return r.json().catch(() => ({}));
}
async function refresh() {
  let s;
  try { s = await (await fetch("/api/state")).json(); } catch { $("statusText").textContent = "Companion not running"; $("status").className = "pill bad"; return; }
  const c = s.cloud;
  $("status").className = "pill " + (c.ok ? "ok" : c.ok === false ? "bad" : "");
  $("statusText").textContent = c.ok ? "Syncing" : c.ok === false ? "Offline, retrying" : "Connecting…";
  $("cloudState").innerHTML = c.ok ? '<span class="green">Connected</span>' : c.ok === false ? '<span class="red">Offline</span>' : "…";
  $("cloudSub").textContent = c.ok ? "Last upload " + ago(c.lastUpload) : (c.error || "");
  $("shared").textContent = c.uploadedTotal.toLocaleString();
  const net = c.markets.reduce((n, m) => n + m.prices, 0);
  $("network").textContent = net.toLocaleString();
  $("networkSub").textContent = c.markets.length ? "in " + c.markets.length + " market" + (c.markets.length > 1 ? "s" : "") : "in your markets";
  $("down").textContent = c.lastDownload ? ago(c.lastDownload) : "–";
  $("version").textContent = "Version " + s.version;
  if (firstVersion === null) firstVersion = s.version;
  else if (s.version !== firstVersion) return location.reload();   // the companion was updated: load its new window
  const u = s.update;
  $("update").style.display = u ? "flex" : "none";
  if (u) {
    $("updateText").textContent = u.status === "downloading" ? "Downloading APC Companion " + u.latest + "…"
      : u.status === "installing" ? "Installing APC Companion " + u.latest + ". The companion restarts in a moment."
      : u.status === "failed" ? "Update to " + u.latest + " failed: " + u.reason + "."
      : "APC Companion " + u.latest + " is available." + (u.installable ? "" : " Download it from the release page.");
    $("updateNotes").style.display = u.url ? "" : "none";
    $("updateNotes").textContent = u.installable ? "What's new" : "Release page";
    $("updateInstall").style.display = u.installable && u.status !== "downloading" && u.status !== "installing" ? "" : "none";
    $("updateInstall").textContent = u.status === "failed" ? "Try again" : "Install update";
  }
  const rows = [];
  let count = 0;
  for (const g of s.games) for (const a of g.accounts) {
    count++;
    const markets = a.markets.filter(m => m.split("/")[1]);   // captures without a realm name are not shared
    rows.push("<tr><td>" + esc(a.name) + "</td><td>" + (markets.length ? markets.map(m => '<span class="tag">' + market(m) + "</span>").join("") : '<span class="sub">no prices yet</span>')
      + "</td><td>" + a.prices + "</td><td>" + (a.savedAt ? ago(a.savedAt) : '<span class="sub">not saved yet</span>') + '</td><td class="path" title="' + esc(g.folder) + '">'
      + esc(g.folder.split(/[\\/]/).slice(-2).join("\\")) + "</td><td>" + (g.enabled ? '<span class="green">On</span>' : '<span class="sub">Paused</span>') + "</td></tr>");
  }
  $("accountsSub").textContent = count ? count + " account" + (count > 1 ? "s" : "") + " in " + s.games.length + " folder" + (s.games.length > 1 ? "s" : "") : "";
  $("accounts").innerHTML = rows.length ? "<table><tr><th>Account</th><th>Markets</th><th>Prices</th><th>Last WoW save</th><th>Folder</th><th>Sync</th></tr>" + rows.join("") + "</table>"
    : '<div class="empty">No WoW folder with Auction Price Capture found yet. Install the addon from CurseForge, or add your WoW folder in Settings.</div>';
  if (!busy) { $("startWithWindows").checked = s.settings.startWithWindows; $("relay").checked = s.settings.relay; }
  const icon = { up: '<span class="gold">▲</span>', down: '<span class="blue">▼</span>', warn: '<span class="red">!</span>', ok: '<span class="green">✓</span>', info: '<span class="sub">•</span>' };
  $("log").innerHTML = s.activity.map(e => "<div><time>" + clock(e.at) + "</time>" + (icon[e.kind] || icon.info) + "<span>" + esc(e.text) + "</span></div>").join("");
}
for (const id of ["startWithWindows", "relay"]) $(id).addEventListener("change", async e => {
  busy = true; await post("/api/settings", { [id]: e.target.checked }); busy = false; refresh();
});
$("rescan").onclick = async () => { await post("/api/rescan"); refresh(); };
$("updateNotes").onclick = () => post("/api/open-release");
$("updateInstall").onclick = async () => {
  $("updateInstall").style.display = "none";
  const r = await post("/api/update");
  if (!r.ok && r.reason) alert(r.reason);
  refresh();
};
$("addFolder").onclick = async () => {
  const r = await post("/api/folder", { path: $("folder").value });
  if (r.ok) $("folder").value = ""; else alert(r.reason || "Could not add that folder.");
  refresh();
};
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>`;
