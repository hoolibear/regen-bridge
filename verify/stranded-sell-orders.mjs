#!/usr/bin/env node
// Open Regen marketplace sell orders priced in a currency that arrives over
// the Axelar channel (channel-48). READ ONLY.
//
// Why it matters: MsgBuyDirect in regen-ledger v7.5.0
// (x/ecocredit/marketplace/keeper/msg_buy_direct.go) checks only that the
// bid denom equals the order's market denom. It does not consult the allowed
// currency list. Removing a currency from that list (Regen proposal 86) stops
// NEW orders in it; orders already open stay fillable, by anyone still
// holding the bridged coin, for a coin the seller can no longer take home.
//
//   node stranded-sell-orders.mjs [--mine regen1...,regen1...]

import { createHash } from "node:crypto";

const LCDS = ["https://regen-api.polkachu.com", "https://rest-regen.ecostake.com", "http://public-rpc.regen.vitwit.com:1317"];
const CHANNEL = "channel-48";
const mine = new Set((process.argv.includes("--mine") ? process.argv[process.argv.indexOf("--mine") + 1] : "").split(",").filter(Boolean));

async function get(route, height) {
  let last;
  for (const base of LCDS) {
    try {
      const r = await fetch(base + route, { headers: { accept: "application/json", ...(height ? { "x-cosmos-block-height": String(height) } : {}) } });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) { last = e; }
  }
  throw new Error(`${route}: ${last?.message}`);
}

const latest = await get("/cosmos/base/tendermint/v1beta1/blocks/latest");
const height = Number(latest.block.header.height) - 2;

// Every sell order, every page.
const orders = [];
let key = null;
do {
  const j = await get(`/regen/ecocredit/marketplace/v1/sell-orders?pagination.limit=200${key ? `&pagination.key=${encodeURIComponent(key)}` : ""}`, height);
  orders.push(...(j.sell_orders ?? []));
  key = j.pagination?.next_key ?? null;
} while (key);

// A denom is bridged over the Axelar channel when its IBC trace starts with transfer/channel-48.
const traceCache = new Map();
async function overAxelar(denom) {
  if (!denom.startsWith("ibc/")) return null;
  if (traceCache.has(denom)) return traceCache.get(denom);
  let out = null;
  try {
    const j = await get(`/ibc/apps/transfer/v1/denoms/${denom.slice(4)}`, height);
    const trace = (j.denom?.trace ?? []).map((t) => `${t.port_id}/${t.channel_id}`).join("/");
    const base = j.denom?.base;
    if (trace.startsWith(`transfer/${CHANNEL}`)) {
      // Never trust the label alone: the hash must rebuild from the path.
      const rebuilt = "ibc/" + createHash("sha256").update(`${trace}/${base}`).digest("hex").toUpperCase();
      if (rebuilt !== denom) throw new Error(`trace does not rebuild ${denom}`);
      out = { base, trace };
    }
  } catch (e) { out = { base: "UNKNOWN", trace: `lookup failed: ${e.message}` }; }
  traceCache.set(denom, out);
  return out;
}

const flagged = [];
for (const o of orders) {
  const hit = await overAxelar(o.ask_denom);
  if (hit) flagged.push({ id: o.id, seller: o.seller, batch: o.batch_denom, quantity: o.quantity, askAmount: o.ask_amount, askDenom: o.ask_denom, base: hit.base, expiration: o.expiration ?? null, ours: mine.has(o.seller) });
}

console.log(`regen-1 height ${height}: ${orders.length} open sell orders, ${flagged.length} priced in a currency bridged over ${CHANNEL}`);
const bySeller = new Map();
for (const f of flagged) bySeller.set(f.seller, (bySeller.get(f.seller) ?? 0) + 1);
for (const f of flagged) console.log(`  #${f.id} ${f.batch} qty ${f.quantity} at ${f.askAmount} ${f.base} seller ${f.seller}${f.ours ? "  <-- OURS" : ""}${f.expiration ? ` expires ${f.expiration}` : " no expiry"}`);
console.log(`sellers: ${[...bySeller].map(([s, n]) => `${s} (${n})`).join(", ") || "none"}`);
if (process.argv.includes("--json")) console.log(JSON.stringify({ height, total: orders.length, flagged }, null, 2));
