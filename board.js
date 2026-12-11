const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { observationsFromMarketFile } = require("./cloud/core");

const items = new Map([
  [14047, "Runecloth"], [4304, "Thick Leather"], [4338, "Mageweave Cloth"],
  [4234, "Heavy Leather"], [4306, "Silk Cloth"], [2835, "Rough Stone"],
  [2592, "Wool Cloth"], [7912, "Solid Stone"], [2838, "Heavy Stone"], [13463, "Dreamfoil"],
]);

const validItemId = id => Number.isInteger(id) && id > 0 && id <= 2147483647;

function parseSnapshots(text) {
  const observations = [];
  let market;
  for (const line of text.split(/\r?\n/)) {
    const section = line.match(/^\s*\["([0-9]+\/[^"\\/]*\/(?:Alliance|Horde))"\]\s*=\s*\{\s*$/);
    if (section) market = section[1];
    if (/^\s*},?\s*$/.test(line)) market = undefined;
    const row = line.match(/^\s*\[(\d+)\]\s*=\s*"(\d+),(\d+),(\d+)",?\s*$/);
    if (!market || !row) continue;
    const [itemId, unitCopper, quantity, observedAt] = row.slice(1).map(Number);
    if (!validItemId(itemId) || ![unitCopper, quantity, observedAt].every(n => Number.isSafeInteger(n) && n > 0)) continue;
    observations.push({ market, itemId, unitCopper, quantity, observedAt });
  }
  return { version: 1, observations };
}

function mergeSnapshots(feeds) {
  const newest = new Map();
  for (const feed of feeds) {
    if (feed?.version !== 1 || !Array.isArray(feed.observations)) continue;
    for (const row of feed.observations) {
      if (!row || typeof row.market !== "string"
          || !/^\d+\/[^/]+\/(Alliance|Horde)$/.test(row.market) || !validItemId(row.itemId)
          || ![row.unitCopper, row.quantity, row.observedAt].every(n => Number.isSafeInteger(n) && n > 0)) continue;
      const key = row.market + "/" + row.itemId;
      const previous = newest.get(key);
      if (!previous || row.observedAt > previous.observedAt) newest.set(key, row);
    }
  }
  return {
    version: 1,
    observations: [...newest.values()].map(({ market, itemId, unitCopper, quantity, observedAt }) =>
      ({ market, itemId, unitCopper, quantity, observedAt })),
  };
}

async function readContributor(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || error.code === "ENOENT") return {};
    throw error;
  }
}

async function publishSnapshot(savedFile, output) {
  const local = parseSnapshots(await fs.readFile(savedFile, "utf8"));
  if (!local.observations.length) return;
  const previous = await readContributor(output);
  const merged = mergeSnapshots([previous, local]);
  if (JSON.stringify(previous) === JSON.stringify(merged)) return;
  const temporary = output + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, JSON.stringify(merged, null, 2), { flag: "wx" });
    await fs.rename(temporary, output);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

// The addon folder that belongs to <game>/WTF/Account/<account>/SavedVariables/AuctionPriceCapture.lua
function addonFolderFor(savedFile) {
  return path.join(path.dirname(savedFile), "..", "..", "..", "..", "Interface", "AddOns", "AuctionPriceCapture");
}

function luaString(text) {
  return '"' + text.replace(/[\x00-\x1f\x7f]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

// Lua file the addon loads on /reload: the newest observation per item and market across the network.
function networkLua(merged) {
  const markets = new Map();
  for (const row of merged.observations) {
    if (!markets.has(row.market)) markets.set(row.market, []);
    markets.get(row.market).push(row);
  }
  const lines = ["-- Written by the price board. Newest network price per item; do not edit.", "AuctionPriceCaptureNetwork = {"];
  for (const [market, rows] of [...markets].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push("  [" + luaString(market) + "] = {");
    for (const row of rows.sort((a, b) => a.itemId - b.itemId)) {
      lines.push("    [" + row.itemId + '] = "' + [row.unitCopper, row.quantity, row.observedAt].join(",") + '",');
    }
    lines.push("  },");
  }
  lines.push("}", "");
  return lines.join("\n");
}

async function writeIfChanged(file, text) {
  const previous = await fs.readFile(file, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (previous === text) return;
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, text, { flag: "wx" });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

// Cloud mode (off unless APC_CLOUD_URL is set): upload new local prices to the price service and
// download this player's markets. SavedVariables also holds prices heard in game
// (AuctionPriceCaptureReceived), and parseSnapshots reads those too, so a board relays them as well.
// The install key is random, kept in APC_CLOUD_KEY_FILE (default .apc-cloud-key next to board.js),
// and says nothing about the player.
const cloudMaxAge = 7 * 24 * 3600;
function cloudClient(baseUrl, keyFile, pullMs) {
  const uploaded = new Map();   // "market/itemId" -> newest observedAt the service accepted
  const feeds = new Map();      // market -> { etag, observations }
  let pulledAt = 0;
  const key = (async () => {
    const text = await fs.readFile(keyFile, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
    if (/^[a-f0-9]{32}$/.test(text.trim())) return text.trim();
    const created = randomBytes(16).toString("hex");
    await fs.writeFile(keyFile, created, { flag: "wx" }).catch(async error => {
      if (error.code !== "EEXIST") throw error;
    });
    return (await fs.readFile(keyFile, "utf8")).trim();
  })();
  const shareable = row => /^\d+\/[^/]+\/(Alliance|Horde)$/.test(row.market);
  async function sync(local) {
    const now = Math.floor(Date.now() / 1000);
    const fresh = local.observations.filter(row => shareable(row) && row.observedAt > now - cloudMaxAge
      && (uploaded.get(row.market + "/" + row.itemId) || 0) < row.observedAt);
    for (let start = 0; start < fresh.length; start += 500) {
      const batch = fresh.slice(start, start + 500);
      const response = await fetch(baseUrl + "/v1/prices", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: await key, observations: batch }),
      });
      if (!response.ok) throw new Error("upload " + response.status);
      for (const row of batch) uploaded.set(row.market + "/" + row.itemId, row.observedAt);
    }
    // Returns what happened, for status displays: rows uploaded, and whether markets were checked.
    const result = { uploaded: fresh.length, pulled: false, updatedMarkets: 0 };
    if (Date.now() - pulledAt < pullMs) return result;
    pulledAt = Date.now();
    result.pulled = true;
    for (const market of new Set(local.observations.filter(shareable).map(row => row.market))) {
      const previous = feeds.get(market);
      const response = await fetch(baseUrl + "/v1/market?m=" + encodeURIComponent(market),
        { headers: previous ? { "If-None-Match": previous.etag } : {} });
      if (response.status === 304 || response.status === 404) continue;
      if (!response.ok) throw new Error("download " + response.status);
      feeds.set(market, { etag: response.headers.get("etag"), observations: observationsFromMarketFile(await response.json()) });
      result.updatedMarkets++;
    }
    return result;
  }
  return { sync, feed: () => ({ version: 1, observations: [...feeds.values()].flatMap(feed => feed.observations) }),
    markets: () => [...feeds].map(([market, feed]) => ({ market, prices: feed.observations.length })) };
}

async function main() {
  const savedFile = process.argv[2];
  if (!savedFile) throw new Error("Pass the path to AuctionPriceCapture.lua in SavedVariables.");
  const contributorFolder = process.argv[3];
  const contributorId = process.argv[4];
  if (contributorFolder && !(await fs.stat(contributorFolder)).isDirectory()) {
    throw new Error("The contributor folder must be an existing directory.");
  }
  if (contributorId && (!contributorFolder || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(contributorId))) {
    throw new Error("Use a contributor folder and an ID with up to 64 letters, digits, underscores or hyphens.");
  }
  const cloud = process.env.APC_CLOUD_URL ? cloudClient(process.env.APC_CLOUD_URL.replace(/\/+$/, ""),
    process.env.APC_CLOUD_KEY_FILE || path.join(__dirname, ".apc-cloud-key"),
    Number(process.env.APC_CLOUD_PULL_MS || 60000)) : null;
  const networked = Boolean(contributorFolder || cloud);
  const page = await fs.readFile(path.join(__dirname, "board.html"));
  const readPrices = async () => {
    const [text, info] = await Promise.all([fs.readFile(savedFile, "utf8"), fs.stat(savedFile)])
      .catch(error => {
        if (networked && error.code === "ENOENT") return ["", { mtimeMs: 0 }];
        throw error;
      });
    const local = parseSnapshots(text);
    const savedAt = Math.floor(info.mtimeMs / 1000);
    if (!networked) {
      const json = JSON.stringify({ ...local, savedAt }, null, 2);
      await fs.writeFile(path.join(__dirname, "prices.json"), json);
      return json;
    }
    return JSON.stringify({ ...(await networkMerged(local)), savedAt }, null, 2);
  };
  const networkMerged = async local => {
    const files = contributorFolder ? await fs.readdir(contributorFolder, { withFileTypes: true }) : [];
    const contributors = await Promise.all(files.filter(file => file.isFile() && file.name.endsWith(".json"))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(file => readContributor(path.join(contributorFolder, file.name))));
    return mergeSnapshots([local, ...contributors, ...(cloud ? [cloud.feed()] : [])]);
  };
  const addonFolder = addonFolderFor(savedFile);
  let exportNetwork;
  // APC_NETWORK_FILE=off: a second board for another WoW account on the same game install shares the
  // AddOns folder, so only one board should write NetworkPrices.lua.
  if (networked && process.env.APC_NETWORK_FILE !== "off" && await fs.stat(addonFolder).then(info => info.isDirectory(), () => false)) {
    const networkFile = path.join(addonFolder, "NetworkPrices.lua");
    exportNetwork = async () => {
      try {
        const text = await fs.readFile(savedFile, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
        await writeIfChanged(networkFile, networkLua(await networkMerged(parseSnapshots(text))));
      } catch (error) {
        console.error("Network price file will retry: " + (error.code || error.message));
      } finally {
        setTimeout(exportNetwork, 1000).unref();
      }
    };
  }
  const server = http.createServer(async (request, response) => {
    try {
      if (request.url === "/") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
      } else if (request.url === "/prices.json") {
        const json = await readPrices();
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(json);
      } else if (request.url === "/items.json") {
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify([...items]));
      } else response.writeHead(404).end();
    } catch (error) {
      if (!response.headersSent) response.writeHead(503);
      response.end(error.code === "ENOENT" ? "Waiting for the first WoW save." : "Could not read the WoW export.");
    }
  });
  if (exportNetwork) server.once("listening", exportNetwork);
  const port = Number(process.env.TIERWATCH_BOARD_PORT || 8736);
  if (contributorId) {
    const output = path.join(contributorFolder, "capture-" + contributorId + ".json");
    const publish = async () => {
      try {
        await publishSnapshot(savedFile, output);
      } catch (error) {
        // ENOENT just means this WoW account has not saved any prices yet.
        if (error.code !== "ENOENT") console.error("Price export will retry: " + (error.code || error.message));
      } finally {
        setTimeout(publish, 1000).unref();
      }
    };
    server.once("listening", publish);
  }
  if (cloud) {
    let lastProblem = "";
    const syncCloud = async () => {
      try {
        const text = await fs.readFile(savedFile, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
        await cloud.sync(parseSnapshots(text));
        lastProblem = "";
      } catch (error) {
        const problem = error.code || error.cause?.code || error.message;
        if (problem !== lastProblem) console.error("Cloud sync will retry: " + problem);
        lastProblem = problem;
      } finally {
        setTimeout(syncCloud, 2000).unref();
      }
    };
    server.once("listening", syncCloud);
  }
  server.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { parseSnapshots, mergeSnapshots, networkLua, cloudClient, writeIfChanged };
