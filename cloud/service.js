// Local test version of the APC price service. Same API the online version will have.
//   POST /v1/prices            { key, observations: [{ market, itemId, unitCopper, quantity, observedAt }] }
//   GET  /v1/market?m=<market> one market's newest prices (ETag, so unchanged files cost nothing)
//   GET  /v1/markets           markets and item counts
//   GET  /v1/health            ok, counts, last publish
// Env: APC_CLOUD_PORT (8742), APC_CLOUD_DATA (cloud\data\state.json), APC_CLOUD_PUBLISH_MS (60000).
// Listens on 127.0.0.1 only.
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { PriceStore } = require("./core");

const maxBody = 64 * 1024;

async function start({ port = 8742, dataFile, publishMs = 60000, clock } = {}) {
  const store = new PriceStore({}, clock);
  if (dataFile) {
    const text = await fs.readFile(dataFile, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (text) store.load(JSON.parse(text));
  }
  // Market files are rebuilt on a timer (like the online cache), not on every upload.
  let published = new Map(), publishedVersion = -1, savedVersion = store.version, publishedAt = 0;
  async function publish() {
    store.prune();
    if (store.version !== publishedVersion) {
      const next = new Map();
      for (const { market } of store.markets()) {
        const body = JSON.stringify(store.marketFile(market));
        next.set(market, { body, etag: '"' + createHash("sha256").update(body).digest("hex").slice(0, 16) + '"' });
      }
      published = next;
      publishedVersion = store.version;
    }
    publishedAt = Math.floor(Date.now() / 1000);
    if (dataFile && store.version !== savedVersion) {
      await fs.mkdir(path.dirname(dataFile), { recursive: true });
      const temporary = dataFile + "." + randomUUID() + ".tmp";
      await fs.writeFile(temporary, JSON.stringify(store));
      await fs.rename(temporary, dataFile);
      savedVersion = store.version;
    }
  }
  await publish();
  const timer = setInterval(() => publish().catch(error => console.error("Publish will retry: " + error.message)), publishMs);
  timer.unref();

  const send = (response, status, body, headers = {}) =>
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers })
      .end(typeof body === "string" ? body : JSON.stringify(body));

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (request.method === "POST" && url.pathname === "/v1/prices") {
      let size = 0, chunks = [];
      request.on("data", chunk => {
        size += chunk.length;
        if (size > maxBody) { send(response, 413, { ok: false, reason: "body too large" }); request.destroy(); return; }
        chunks.push(chunk);
      });
      request.on("end", () => {
        if (response.headersSent) return;
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { return send(response, 400, { ok: false, reason: "not JSON" }); }
        // APC_TRUST_IP_HEADER (tests only): take the uploader address from a header, to simulate other networks.
        const ip = (process.env.APC_TRUST_IP_HEADER && request.headers[process.env.APC_TRUST_IP_HEADER]) || request.socket.remoteAddress;
        const result = store.accept(body?.key, body?.observations, ip);
        send(response, result.status, result);
      });
    } else if (request.method === "GET" && url.pathname === "/v1/market") {
      const file = published.get(url.searchParams.get("m") || "");
      if (!file) return send(response, 404, { ok: false, reason: "no prices for that market yet" });
      if (request.headers["if-none-match"] === file.etag) return response.writeHead(304, { ETag: file.etag }).end();
      send(response, 200, file.body, { ETag: file.etag, "Cache-Control": "public, max-age=30" });
    } else if (request.method === "GET" && url.pathname === "/v1/markets") {
      send(response, 200, { version: 1, markets: store.markets() });
    } else if (request.method === "GET" && url.pathname === "/v1/companion") {
      send(response, 200, { latest: process.env.APC_COMPANION_LATEST || "1.0.0", url: process.env.APC_COMPANION_URL || "",
      zip: process.env.APC_COMPANION_ZIP || "", sha256: process.env.APC_COMPANION_SHA256 || "" });
    } else if (request.method === "GET" && url.pathname === "/v1/health") {
      send(response, 200, { ok: true, prices: store.prices.size, markets: store.markets().length, publishedAt });
    } else send(response, 404, { ok: false, reason: "not found" });
  });
  await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
  return { server, store, publish, url: "http://127.0.0.1:" + server.address().port,
    close: () => { clearInterval(timer); return new Promise(resolve => server.close(resolve)); } };
}

if (require.main === module) {
  start({
    port: Number(process.env.APC_CLOUD_PORT || 8742),
    dataFile: process.env.APC_CLOUD_DATA || path.join(__dirname, "data", "state.json"),
    publishMs: Number(process.env.APC_CLOUD_PUBLISH_MS || 60000),
  }).then(service => console.log(service.url), error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { start };
