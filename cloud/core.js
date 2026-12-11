// APC price service core: validation, newest-price merge, per-market files, expiry, rate limits.
// No I/O here, so the same logic can later run in a Cloudflare Worker.
const { createHash } = require("node:crypto");

const MARKET = /^\d{1,3}\/[^/"\\\x00-\x1f]{1,48}\/(Alliance|Horde)$/;
const KEY = /^[a-f0-9]{32}$/;

const defaults = {
  maxRowsPerUpload: 500,
  maxAgeSeconds: 7 * 24 * 3600,      // older prices are refused and drop out of market files
  maxFutureSeconds: 300,             // allow a little clock difference between PCs and the server
  maxUnitCopper: 100000 * 10000,     // 100 000 gold per unit
  maxQuantity: 10000000,
  uploadsPerMinute: 30,              // per install key
  // Trust: a price more than outlierFactor away from the current one is held until confirmed.
  outlierFactor: 4,
  staleBaselineSeconds: 24 * 3600,   // a current price older than this protects nothing
  holdSeconds: 24 * 3600,            // held prices wait this long for a confirmation
  confirmTolerance: 0.25,            // a confirmation must be within 25 % of the held price
  confirmGapSeconds: 60,             // and seen at a different time (not the same relayed sighting)
};

// Decides what to do with a valid row. current = stored { unitCopper, observedAt } or null,
// held = recent held rows for the same item [{ unitCopper, observedAt, by, src, heldAt }],
// row carries by (contributor) and src (network). Returns "accept" | "hold" | "older".
function trustDecision(limits, current, row, held, now) {
  if (!current) return "accept";
  if (row.observedAt <= current.observedAt) return "older";
  const ratio = row.unitCopper / current.unitCopper;
  if (ratio <= limits.outlierFactor && ratio >= 1 / limits.outlierFactor) return "accept";
  if (current.observedAt < now - limits.staleBaselineSeconds) return "accept";
  const confirmed = held.some(h => h.heldAt >= now - limits.holdSeconds && h.by !== row.by && h.src !== row.src
    && Math.abs(h.unitCopper / row.unitCopper - 1) <= limits.confirmTolerance
    && Math.abs(h.observedAt - row.observedAt) >= limits.confirmGapSeconds);
  return confirmed ? "accept" : "hold";
}

// Network of an uploader (IPv4 /24, IPv6 /48), one-way hashed: two keys from one home count as one source.
function sourceOf(ip) {
  const text = String(ip || "").replace(/^::ffff:/, "");
  const network = text.includes(".") ? text.split(".").slice(0, 3).join(".") : text.split(":").slice(0, 3).join(":");
  return createHash("sha256").update("src:" + network).digest("hex").slice(0, 12);
}

const validItemId = id => Number.isInteger(id) && id > 0 && id <= 2147483647;
const positive = n => Number.isSafeInteger(n) && n > 0;

// Short, one-way id for an install key: lets later trust checks count contributors without storing keys.
const contributorOf = key => createHash("sha256").update(key).digest("hex").slice(0, 12);

class PriceStore {
  constructor(options = {}, clock = () => Math.floor(Date.now() / 1000)) {
    this.limits = { ...defaults, ...options };
    this.clock = clock;
    this.prices = new Map();   // "market/itemId" -> { market, itemId, unitCopper, quantity, observedAt, by }
    this.uploads = new Map();  // key -> [unix seconds of recent uploads]
    this.held = new Map();     // "market/itemId" -> outliers waiting for a confirmation (not saved)
    this.version = 0;          // bumps on every change, so callers know when to rebuild or save
  }

  rejectRow(row, now) {
    if (!row || typeof row !== "object") return "not an object";
    if (typeof row.market !== "string" || !MARKET.test(row.market)) return "bad market";
    if (!validItemId(row.itemId)) return "bad itemId";
    if (![row.unitCopper, row.quantity, row.observedAt].every(positive)) return "bad numbers";
    if (row.unitCopper > this.limits.maxUnitCopper) return "price too high";
    if (row.quantity > this.limits.maxQuantity) return "quantity too high";
    if (row.observedAt > now + this.limits.maxFutureSeconds) return "from the future";
    if (row.observedAt < now - this.limits.maxAgeSeconds) return "too old";
    return null;
  }

  // Returns { ok, status, accepted, updated, held, rejected, reason }. ip = uploader address (for trust).
  accept(key, rows, ip) {
    if (typeof key !== "string" || !KEY.test(key)) return { ok: false, status: 401, reason: "bad key" };
    if (!Array.isArray(rows)) return { ok: false, status: 400, reason: "observations must be a list" };
    if (rows.length > this.limits.maxRowsPerUpload) return { ok: false, status: 413, reason: "too many rows" };
    const now = this.clock();
    const recent = (this.uploads.get(key) || []).filter(at => at > now - 60);
    if (recent.length >= this.limits.uploadsPerMinute) return { ok: false, status: 429, reason: "slow down" };
    recent.push(now);
    this.uploads.set(key, recent);
    const by = contributorOf(key), src = sourceOf(ip);
    let accepted = 0, updated = 0, heldCount = 0;
    const rejected = {};
    for (const row of rows) {
      const reason = this.rejectRow(row, now);
      if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
      accepted++;
      const id = row.market + "/" + row.itemId;
      const waiting = (this.held.get(id) || []).filter(h => h.heldAt >= now - this.limits.holdSeconds);
      const decision = trustDecision(this.limits, this.prices.get(id) || null, { ...row, by, src }, waiting, now);
      if (decision === "older") continue;
      if (decision === "hold") {
        waiting.push({ unitCopper: row.unitCopper, quantity: row.quantity, observedAt: row.observedAt, by, src, heldAt: now });
        this.held.set(id, waiting.slice(-20));
        heldCount++;
        continue;
      }
      this.prices.set(id, { market: row.market, itemId: row.itemId, unitCopper: row.unitCopper,
        quantity: row.quantity, observedAt: row.observedAt, by });
      this.held.delete(id);
      updated++;
    }
    if (updated) this.version++;
    return { ok: true, status: 200, accepted, updated, held: heldCount, rejected };
  }

  prune() {
    const oldest = this.clock() - this.limits.maxAgeSeconds;
    let removed = 0;
    for (const [id, row] of this.prices) if (row.observedAt < oldest) { this.prices.delete(id); removed++; }
    for (const [key, times] of this.uploads) if (!times.some(at => at > this.clock() - 60)) this.uploads.delete(key);
    if (removed) this.version++;
    return removed;
  }

  markets() {
    const counts = new Map();
    for (const row of this.prices.values()) counts.set(row.market, (counts.get(row.market) || 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([market, items]) => ({ market, items }));
  }

  // The file a companion downloads: compact rows [itemId, unitCopper, quantity, observedAt].
  marketFile(market) {
    const rows = [...this.prices.values()].filter(row => row.market === market)
      .sort((a, b) => a.itemId - b.itemId)
      .map(row => [row.itemId, row.unitCopper, row.quantity, row.observedAt]);
    return { version: 1, market, generatedAt: this.clock(), prices: rows };
  }

  toJSON() { return { version: 1, prices: [...this.prices.values()] }; }

  load(data) {
    if (data?.version !== 1 || !Array.isArray(data.prices)) return 0;
    const now = this.clock();
    for (const row of data.prices) {
      if (this.rejectRow(row, now)) continue;
      const id = row.market + "/" + row.itemId;
      const previous = this.prices.get(id);
      if (!previous || row.observedAt > previous.observedAt) this.prices.set(id, { ...row, by: String(row.by || "") });
    }
    this.version++;
    return this.prices.size;
  }
}

// Market file rows -> the { market, itemId, unitCopper, quantity, observedAt } shape board.js merges.
function observationsFromMarketFile(file) {
  if (file?.version !== 1 || typeof file.market !== "string" || !Array.isArray(file.prices)) return [];
  return file.prices.filter(row => Array.isArray(row) && row.length === 4)
    .map(([itemId, unitCopper, quantity, observedAt]) => ({ market: file.market, itemId, unitCopper, quantity, observedAt }));
}

module.exports = { PriceStore, observationsFromMarketFile, contributorOf, sourceOf, trustDecision, MARKET, KEY, defaults };
