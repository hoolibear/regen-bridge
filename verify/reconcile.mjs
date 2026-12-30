#!/usr/bin/env node
// axlREGEN exit reconciliation: native REGEN escrowed on Regen Ledger's
// channel-48 against every place the Axelar-side obligation lives.
//
// READ ONLY. No key, no signer, no transaction. Node 20+, no dependencies.
//
//   node reconcile.mjs                 # read now, print the table, write a JSON record
//   node reconcile.mjs --out <dir>     # where the record goes (default ./axelar-exit-records)
//   node reconcile.mjs --endpoints <file.json>   # override any endpoint in DEFAULTS
//
// What it proves and what it does not is in README.md next to this file.
// Regen and Axelar are each read from two or more operators at one pinned
// height; a disagreement there stops the run. An EVM chain is read at its
// finalized block where a public node serves that state and at head-12 where
// none does; sources that disagree leave the chain UNREAD. Backing is BACKED
// only when every chain has two agreeing finalized reads.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { big, checkEscrowCounter, fmtRegen, reconcile, toJson } from "./accounting.mjs";

const DEFAULTS = {
  regenLcd: ["https://regen-api.polkachu.com", "https://rest-regen.ecostake.com", "http://public-rpc.regen.vitwit.com:1317"],
  axelarLcd: ["https://axelar-api.polkachu.com", "https://axelar-rest.publicnode.com", "https://axelar-lcd.qubelabs.io"],
  regenChannel: "channel-48",
  axelarChannel: "channel-29",
  asset: "uregen",
  symbol: "axlREGEN",
  // Axelar chain name -> EVM chain id and two unrelated public RPCs.
  evm: {
    Ethereum: { id: 1, rpc: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://eth.llamarpc.com"] },
    arbitrum: { id: 42161, rpc: ["https://arb1.arbitrum.io/rpc", "https://arbitrum.drpc.org", "https://arbitrum-one-rpc.publicnode.com"] },
    Avalanche: { id: 43114, rpc: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com"] },
    base: { id: 8453, rpc: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] },
    binance: { id: 56, rpc: ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com"] },
    blast: { id: 81457, rpc: ["https://rpc.blast.io", "https://blast-rpc.publicnode.com"] },
    celo: { id: 42220, rpc: ["https://forno.celo.org", "https://celo.drpc.org", "https://celo-rpc.publicnode.com"] },
    Fantom: { id: 250, rpc: ["https://rpcapi.fantom.network", "https://fantom-rpc.publicnode.com", "https://rpc.fantom.network"] },
    filecoin: { id: 314, rpc: ["https://api.node.glif.io/rpc/v1", "https://rpc.ankr.com/filecoin", "https://filecoin.chainup.net/rpc/v1"] },
    fraxtal: { id: 252, rpc: ["https://rpc.frax.com", "https://fraxtal-rpc.publicnode.com"] },
    kava: { id: 2222, rpc: ["https://evm.kava.io", "https://kava-evm-rpc.publicnode.com"] },
    linea: { id: 59144, rpc: ["https://rpc.linea.build", "https://linea.drpc.org", "https://linea-rpc.publicnode.com"] },
    mantle: { id: 5000, rpc: ["https://rpc.mantle.xyz", "https://mantle.drpc.org", "https://mantle-rpc.publicnode.com"] },
    Moonbeam: { id: 1284, rpc: ["https://moonbeam.api.onfinality.io/public", "https://moonbeam-rpc.publicnode.com", "https://rpc.api.moonbeam.network"] },
    optimism: { id: 10, rpc: ["https://mainnet.optimism.io", "https://optimism.drpc.org", "https://optimism-rpc.publicnode.com"] },
    Polygon: { id: 137, rpc: ["https://1rpc.io/matic", "https://polygon.drpc.org", "https://polygon-bor-rpc.publicnode.com"] },
    scroll: { id: 534352, rpc: ["https://rpc.scroll.io", "https://scroll.drpc.org", "https://scroll-rpc.publicnode.com"] },
  },
};

const args = process.argv.slice(2);
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const cfg = { ...DEFAULTS, ...(argVal("--endpoints") ? JSON.parse(readFileSync(argVal("--endpoints"), "utf8")) : {}) };
const OUT = argVal("--out") ?? "axelar-exit-records";

// ── plumbing ────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(url, init = {}, tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 20000);
    try {
      const r = await fetch(url, { ...init, signal: c.signal });
      const text = await r.text();
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return { status: r.status, text, headers: r.headers };
    } catch (e) { last = e; await sleep(800 * (i + 1)); } finally { clearTimeout(t); }
  }
  throw new Error(`${url}: ${last?.message ?? last}`);
}

/** One LCD read pinned to a height. The node must echo the height it served. */
async function lcd(base, route, height) {
  const r = await http(base + route, { headers: { accept: "application/json", ...(height ? { "x-cosmos-block-height": String(height) } : {}) } });
  if (r.status !== 200) throw new Error(`${base}${route}: HTTP ${r.status} ${r.text.slice(0, 160)}`);
  const served = r.headers.get("grpc-metadata-x-cosmos-block-height");
  if (height && served !== String(height)) throw new Error(`${base}${route}: asked height ${height}, node served ${served}`);
  return JSON.parse(r.text);
}

/** Read the same pinned route from every usable LCD; all answers must be identical. */
async function lcdAgreed(bases, route, height, pick) {
  const got = [];
  for (const b of bases) {
    try { got.push({ base: b, value: JSON.stringify(pick(await lcd(b, route, height))) }); } catch (e) { got.push({ base: b, error: e.message }); }
  }
  const ok = got.filter((g) => !g.error);
  if (ok.length < 2) throw new Error(`fewer than two independent sources answered ${route} at ${height}: ${JSON.stringify(got)}`);
  if (new Set(ok.map((g) => g.value)).size !== 1) throw new Error(`SOURCES DISAGREE on ${route} at ${height}: ${JSON.stringify(got)}`);
  return { value: JSON.parse(ok[0].value), sources: ok.map((g) => g.base), failed: got.filter((g) => g.error) };
}

async function rpc(url, method, params) {
  const r = await http(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = JSON.parse(r.text);
  if (j.error) throw new Error(`${url} ${method}: ${j.error.message}`);
  return j.result;
}

const b64hex = (b64) => Buffer.from(b64, "base64").toString("hex").toUpperCase();
const sha256 = (...parts) => { const h = createHash("sha256"); for (const p of parts) h.update(p); return h.digest(); };

// bech32 encoder (BIP-173), enough to derive the accounts below.
const B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(v) { const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let c = 1; for (const x of v) { const b = c >> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((b >> i) & 1) c ^= G[i]; } return c; }
function bech32(hrp, bytes) {
  const d = []; let acc = 0, bits = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; d.push((acc >> bits) & 31); } }
  if (bits) d.push((acc << (5 - bits)) & 31);
  const e = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = polymod(e.concat(d, [0, 0, 0, 0, 0, 0])) ^ 1;
  return hrp + "1" + d.concat([0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31)).map((x) => B32[x]).join("");
}
/** ibc-go ICS-20 escrow account: sha256("ics20-1" || 0x00 || "port/channel")[:20]. */
const ibcEscrow = (hrp, port, channel) => bech32(hrp, sha256("ics20-1", Buffer.from([0]), `${port}/${channel}`).subarray(0, 20));
/** Axelar's lock account for an asset: sha256(bank denom), 32 bytes (axelar-core
 *  x/nexus/exported/types.go GetEscrowAddress). x/nexus/keeper/lockable_asset.go locks an ICS-20
 *  coin into it when the coin is routed onward through Axelar and unlocks it on the way back, so
 *  its balance is what Axelar holds against REGEN on every chain beyond Axelar itself.
 *  The run stops if this account is not a holder. */
const axelarAssetEscrow = (denom) => bech32("axelar", sha256(denom));

// ── Cosmos side ─────────────────────────────────────────────
async function pinBlock(bases, name) {
  // Tendermint blocks are final when committed. Two blocks back so that every
  // source has it.
  const latest = await lcd(bases[0], "/cosmos/base/tendermint/v1beta1/blocks/latest");
  const height = Number(latest.block.header.height) - 2;
  const b = await lcdAgreed(bases, `/cosmos/base/tendermint/v1beta1/blocks/${height}`, 0, (j) => ({ hash: b64hex(j.block_id.hash), time: j.block.header.time, chainId: j.block.header.chain_id }));
  console.log(`${name}: pinned height ${height} hash ${b.value.hash} (${b.value.time}), agreed by ${b.sources.length} sources`);
  return { height, ...b.value, sources: b.sources };
}

async function pendingPackets(bases, port, channel, height, lookupBase) {
  const r = await lcdAgreed(bases, `/ibc/core/channel/v1/channels/${channel}/ports/${port}/packet_commitments?pagination.limit=1000`, height, (j) => (j.commitments ?? []).map((c) => c.sequence).sort((a, b) => Number(a) - Number(b)));
  const out = [];
  for (const sequence of r.value) {
    // Best effort: recover the packet from the send event. An unindexed or
    // pruned send leaves the amount unknown, and unknown stays unknown.
    let amountUregen = null, denom = null, txhash = null;
    try {
      const q = encodeURIComponent(`send_packet.packet_src_channel='${channel}' AND send_packet.packet_sequence='${sequence}'`);
      const j = await lcd(lookupBase, `/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=1`);
      const tx = (j.tx_responses ?? [])[0];
      for (const ev of tx?.events ?? []) {
        if (ev.type !== "send_packet") continue;
        const a = Object.fromEntries(ev.attributes.map((x) => [x.key, x.value]));
        if (a.packet_sequence !== sequence || a.packet_src_channel !== channel) continue;
        const data = JSON.parse(a.packet_data ?? Buffer.from(a.packet_data_hex, "hex").toString());
        denom = data.denom; txhash = tx.txhash;
        amountUregen = data.denom === "uregen" || data.denom === `transfer/${channel}/uregen` ? data.amount : "0";
      }
    } catch { /* stays unknown */ }
    out.push({ sequence, amountUregen, denom, txhash });
  }
  return out;
}

// ── EVM side ────────────────────────────────────────────────
const SEL_TOTAL_SUPPLY = "0x18160ddd";
const SEL_DECIMALS = "0x313ce567";
const SEL_TOKEN_ADDRESSES = "0x935b13f6"; // tokenAddresses(string)
const encString = (s) => "0000000000000000000000000000000000000000000000000000000000000020" + s.length.toString(16).padStart(64, "0") + Buffer.from(s).toString("hex").padEnd(64, "0");

const short = (e) => String(e?.message ?? e).split("\n")[0].replace(/https?:\/\/\S+/g, "<url>").slice(0, 90);

async function evmChain(name, spec, token, gateway) {
  const row = { chain: name, chainId: spec.id, token, gateway, finality: null, blockNumber: null, blockHash: null, totalSupply: null, sources: [], errors: [] };
  // First choice: the chain's finalized block. Many public nodes keep state
  // for only the newest blocks, so when nobody serves state at the finalized
  // block the read falls back to a block twelve behind the head and says so:
  // that row is then flagged as not finalized, never passed off as final.
  for (const mode of ["finalized", "head-12"]) {
    let anchor = null;
    for (const url of spec.rpc) {
      try {
        if (Number(await rpc(url, "eth_chainId", [])) !== spec.id) throw new Error("wrong chain id");
        let blk = null;
        if (mode === "finalized") { try { blk = await rpc(url, "eth_getBlockByNumber", ["finalized", false]); } catch { blk = null; } }
        else { const head = Number(await rpc(url, "eth_blockNumber", [])); blk = await rpc(url, "eth_getBlockByNumber", ["0x" + (head - 12).toString(16), false]); }
        if (!blk) continue;
        anchor = { number: Number(blk.number), hash: blk.hash };
        break;
      } catch (e) { row.errors.push(`[${mode}] ${url}: ${short(e)}`); }
    }
    if (!anchor) continue;
    const tag = "0x" + anchor.number.toString(16);
    const reads = [];
    for (const url of spec.rpc) {
      try {
        const blk = await rpc(url, "eth_getBlockByNumber", [tag, false]);
        if (!blk || blk.hash !== anchor.hash) throw new Error(`block ${anchor.number} hash ${blk?.hash} != ${anchor.hash}`);
        const code = await rpc(url, "eth_getCode", [token, tag]);
        if (!code || code === "0x") throw new Error("no contract code at the token address");
        const supply = BigInt(await rpc(url, "eth_call", [{ to: token, data: SEL_TOTAL_SUPPLY }, tag])).toString();
        const decimals = Number(BigInt(await rpc(url, "eth_call", [{ to: token, data: SEL_DECIMALS }, tag])));
        const onGateway = "0x" + (await rpc(url, "eth_call", [{ to: gateway, data: SEL_TOKEN_ADDRESSES + encString(cfg.symbol) }, tag])).slice(26);
        reads.push({ url, supply, decimals, onGateway: onGateway.toLowerCase() });
      } catch (e) { row.errors.push(`[${mode}] ${url}: ${short(e)}`); }
    }
    if (reads.length === 0) continue;
    row.finality = mode; row.blockNumber = anchor.number; row.blockHash = anchor.hash;
    if (new Set(reads.map((r) => `${r.supply}|${r.decimals}|${r.onGateway}`)).size !== 1) { row.errors.push(`SOURCES DISAGREE: ${JSON.stringify(reads)}`); return row; }
    if (reads[0].decimals !== 6) { row.errors.push(`decimals ${reads[0].decimals}, expected 6`); return row; }
    if (reads[0].onGateway !== token.toLowerCase()) { row.errors.push(`gateway names ${reads[0].onGateway} as ${cfg.symbol}, Axelar registry says ${token}`); return row; }
    row.totalSupply = reads[0].supply;
    row.sources = reads.map((r) => r.url);
    return row;
  }
  return row;
}

// ── run ─────────────────────────────────────────────────────
async function main() {
  const startedAt = new Date().toISOString();
  const regen = await pinBlock(cfg.regenLcd, "regen");
  const axelar = await pinBlock(cfg.axelarLcd, "axelar");

  // Regen: the channel, its escrow account (derived, then confirmed by the node), its balance.
  const channel = await lcdAgreed(cfg.regenLcd, `/ibc/core/channel/v1/channels/${cfg.regenChannel}/ports/transfer`, regen.height, (j) => ({ state: j.channel.state, counterparty: j.channel.counterparty.channel_id, connection: j.channel.connection_hops[0] }));
  if (channel.value.counterparty !== cfg.axelarChannel) throw new Error(`channel counterparty is ${channel.value.counterparty}, expected ${cfg.axelarChannel}`);
  const client = await lcd(cfg.regenLcd[0], `/ibc/core/channel/v1/channels/${cfg.regenChannel}/ports/transfer/client_state`, regen.height);
  const counterpartyChainId = client.identified_client_state.client_state.chain_id;
  if (counterpartyChainId !== axelar.chainId) throw new Error(`channel client tracks ${counterpartyChainId}, expected ${axelar.chainId}`);
  const escrowAddress = ibcEscrow("regen", "transfer", cfg.regenChannel);
  const nodeEscrow = await lcdAgreed(cfg.regenLcd, `/ibc/apps/transfer/v1/channels/${cfg.regenChannel}/ports/transfer/escrow_address`, regen.height, (j) => j.escrow_address);
  if (nodeEscrow.value !== escrowAddress) throw new Error(`the node names ${nodeEscrow.value} as the escrow of ${cfg.regenChannel}; derived ${escrowAddress}`);
  const escrow = await lcdAgreed(cfg.regenLcd, `/cosmos/bank/v1beta1/balances/${escrowAddress}/by_denom?denom=uregen`, regen.height, (j) => j.balance.amount);
  const regenSupply = await lcdAgreed(cfg.regenLcd, `/cosmos/bank/v1beta1/supply/by_denom?denom=uregen`, regen.height, (j) => j.amount.amount);
  const totalEscrowAllChannels = await lcdAgreed(cfg.regenLcd, `/ibc/apps/transfer/v1/total_escrow/uregen`, regen.height, (j) => j.amount.amount).catch((e) => ({ value: null, error: e.message }));
  // Every transfer channel's escrow, so that a later release can be shown to
  // have touched one channel only, and so the module's counter can be checked
  // against the accounts it describes.
  const escrows = {};
  {
    let key = null;
    const ids = [];
    do {
      const j = await lcd(cfg.regenLcd[0], `/ibc/core/channel/v1/channels?pagination.limit=500${key ? `&pagination.key=${encodeURIComponent(key)}` : ""}`, regen.height);
      for (const c of j.channels ?? []) if (c.port_id === "transfer") ids.push(c.channel_id);
      key = j.pagination?.next_key ?? null;
    } while (key);
    for (const id of ids.sort((x, y) => Number(x.split("-")[1]) - Number(y.split("-")[1]))) {
      const b = await lcdAgreed(cfg.regenLcd.slice(0, 2), `/cosmos/bank/v1beta1/balances/${ibcEscrow("regen", "transfer", id)}/by_denom?denom=uregen`, regen.height, (j) => j.balance.amount);
      if (b.value !== "0") escrows[id] = b.value;
    }
    console.log(`regen: ${ids.length} transfer channels, ${Object.keys(escrows).length} holding REGEN in escrow`);
  }
  const regenPending = await pendingPackets(cfg.regenLcd, "transfer", cfg.regenChannel, regen.height, cfg.regenLcd[0]);

  // Axelar: the voucher denom (derived), its supply, every holder.
  const voucher = "ibc/" + sha256(`transfer/${cfg.axelarChannel}/uregen`).toString("hex").toUpperCase();
  const vq = encodeURIComponent(voucher);
  const voucherSupply = await lcdAgreed(cfg.axelarLcd, `/cosmos/bank/v1beta1/supply/by_denom?denom=${vq}`, axelar.height, (j) => j.amount.amount);
  const owners = await lcdAgreed(cfg.axelarLcd, `/cosmos/bank/v1beta1/denom_owners/${vq}?pagination.limit=1000`, axelar.height, (j) => {
    if (j.pagination?.next_key) throw new Error("more than 1000 Axelar holders: add pagination before trusting this run");
    return j.denom_owners.map((o) => ({ address: o.address, amount: o.balance.amount })).sort((a, b) => a.address.localeCompare(b.address));
  });
  const evmEscrowAddress = axelarAssetEscrow(voucher);
  const axelarPending = await pendingPackets(cfg.axelarLcd, "transfer", cfg.axelarChannel, axelar.height, cfg.axelarLcd[0]);
  const chainState = await lcdAgreed(cfg.axelarLcd, `/axelar/nexus/v1beta1/chain_state/regen`, axelar.height, (j) => ({ activated: j.state.activated, hasUregen: j.state.assets.some((a) => a.denom === cfg.asset && a.is_native_asset) }));
  const ibcPath = await lcdAgreed(cfg.axelarLcd, `/axelar/axelarnet/v1beta1/ibc_path/regen`, axelar.height, (j) => j.ibc_path);
  if (ibcPath.value !== `transfer/${cfg.axelarChannel}`) throw new Error(`Axelar routes regen over ${ibcPath.value}, expected transfer/${cfg.axelarChannel}`);

  // Every chain Axelar has registered the asset on. The list comes from Axelar's own state, not from this file.
  const registered = await lcdAgreed(cfg.axelarLcd, `/axelar/nexus/v1beta1/chains_by_asset/${cfg.asset}`, axelar.height, (j) => j.chains.slice().sort());
  const evmNames = registered.value.filter((c) => c !== "regen" && c !== "Axelarnet");
  const unknown = evmNames.filter((c) => !cfg.evm[c]);
  if (unknown.length) throw new Error(`Axelar registers ${cfg.asset} on chains this run has no RPC for: ${unknown.join(", ")}. Add them; do not skip them.`);
  const evm = [];
  for (const name of evmNames) {
    const info = await lcdAgreed(cfg.axelarLcd, `/axelar/evm/v1beta1/token_info/${name}?asset=${cfg.asset}`, axelar.height, (j) => ({ address: j.address, confirmed: j.confirmed, external: j.is_external, decimals: j.details.decimals, symbol: j.details.symbol }));
    const gw = await lcdAgreed(cfg.axelarLcd, `/axelar/evm/v1beta1/gateway_address/${name}`, axelar.height, (j) => j.address);
    const st = await lcdAgreed(cfg.axelarLcd, `/axelar/nexus/v1beta1/chain_state/${name}`, axelar.height, (j) => j.state.activated);
    const row = await evmChain(name, cfg.evm[name], info.value.address, gw.value);
    row.activated = st.value;
    // Axelar's own queue of transfers approved for this chain and not yet executed there.
    // Best effort, one node; Axelar answers with nothing for a chain it has deactivated.
    row.axelarPendingUregen = null;
    try {
      const q = await lcd(cfg.axelarLcd[0], `/axelar/nexus/v1beta1/transfers_for_chain/${name}/TRANSFER_STATE_PENDING?pagination.limit=1000`, axelar.height);
      row.axelarPendingUregen = (q.transfers ?? []).filter((t) => t.asset?.denom === cfg.asset).reduce((s, t) => s + BigInt(t.asset.amount), 0n).toString();
    } catch (e) { row.errors.push(`[axelar queue] ${short(e)}`); }
    evm.push(row);
    console.log(`  ${name.padEnd(10)} ${row.totalSupply == null ? "UNREAD".padStart(22) : fmtRegen(big(row.totalSupply)).padStart(22)}  block ${row.blockNumber} ${row.finality} ${row.sources.length} source(s)${row.activated ? "" : "  (chain deactivated on Axelar)"}`);
  }
  const unread = evm.filter((c) => c.totalSupply == null);

  const record = {
    schema: "axlregen-exit-reconciliation/v1",
    startedAt, finishedAt: null,
    unit: "uregen (10^-6 REGEN); every amount is an exact integer string",
    regen: { chainId: regen.chainId, height: regen.height, blockHash: regen.hash, blockTime: regen.time, sources: regen.sources, channel: cfg.regenChannel, channelState: channel.value.state, connection: channel.value.connection, counterpartyChainId, escrowAddress, escrowUregen: escrow.value, totalSupplyUregen: regenSupply.value, ibcTotalEscrowAllChannelsUregen: totalEscrowAllChannels.value, escrows, pendingOut: regenPending },
    axelar: { chainId: axelar.chainId, height: axelar.height, blockHash: axelar.hash, blockTime: axelar.time, sources: axelar.sources, channel: cfg.axelarChannel, voucherDenom: voucher, voucherSupply: voucherSupply.value, owners: owners.value, evmEscrowAddress, regenChainActivated: chainState.value.activated, registeredChains: registered.value, pendingOut: axelarPending },
    evm,
    complete: unread.length === 0,
    regenActivatedOnAxelar: chainState.value.activated,
    // Final only when the route is closed at both ends ON CHAIN. A date is not evidence.
    final: chainState.value.activated === false && channel.value.state === "STATE_CLOSED",
    result: null,
  };

  const r = reconcile({ regen: record.regen, axelar: record.axelar, evm });
  record.result = toJson(r);
  const line = (k, v) => console.log(`  ${k.padEnd(60)} ${v.padStart(24)}`);
  console.log(`\nRECONCILIATION (REGEN, 6 decimals exact)`);
  line("Regen escrow, " + cfg.regenChannel, fmtRegen(r.escrow));
  line("Axelar voucher supply", fmtRegen(r.supply));
  line("  escrow minus voucher supply (L1 residual)", fmtRegen(r.l1Residual));
  line("  of which explained by pending packets of known size", fmtRegen(r.l1Explained));
  line("  UNRESOLVED", fmtRegen(r.l1Unresolved) + (r.l1UnknownPackets ? ` (+${r.l1UnknownPackets} pending packet(s) of unknown size)` : ""));
  line("Axelar holders, summed", fmtRegen(r.ownersSum));
  line("  Axelar's lock account (REGEN routed onward)", fmtRegen(r.evmEscrow));
  line(`  ${r.axelarAccounts.length} other Axelar accounts`, fmtRegen(r.axelarAccountsSum));
  line(`axlREGEN read on ${evm.length - r.unread.length} of ${evm.length} EVM chains, summed`, fmtRegen(r.evmSum));
  line("  of which on chains Axelar has deactivated", fmtRegen(r.evmSumInactive));
  line("  lock account minus EVM supply read (L3 residual)", fmtRegen(r.l3Residual));
  console.log(`\nWHERE THE ESCROW'S OBLIGATIONS LIVE (sums to the escrow exactly)`);
  line("circulating as axlREGEN on the EVM chains read", fmtRegen(r.partition.evmCirculatingRead));
  line(r.unread.length ? `in Axelar's lock account, on no chain read (see README; unread: ${r.unread.join(", ")})` : "in Axelar's lock account, on no EVM chain (see README)", fmtRegen(r.partition.axelarEvmEscrowNotReadOnEvm));
  line("held as vouchers by Axelar accounts", fmtRegen(r.partition.axelarAccounts));
  line("in the Regen escrow with no voucher on Axelar", fmtRegen(r.partition.regenEscrowNotOnAxelar));
  line("TOTAL", fmtRegen(r.partitionSum));
  if (totalEscrowAllChannels.value != null) {
    const c = checkEscrowCounter(escrows, totalEscrowAllChannels.value);
    record.escrowCounter = toJson(c);
    console.log(`\nREGEN TRANSFER MODULE`);
    line(`escrow accounts of ${Object.keys(escrows).length} channels, summed`, fmtRegen(c.sum));
    line("total_escrow counter for uregen", fmtRegen(c.counter));
    line(c.ok ? "  counter equals the accounts" : "  COUNTER DIFFERS FROM THE ACCOUNTS BY", fmtRegen(c.difference));
  }
  {
    const read = evm.filter((c) => c.axelarPendingUregen != null);
    const queued = read.reduce((s, c) => s + BigInt(c.axelarPendingUregen), 0n);
    record.axelarQueue = { chainsAnswered: read.length, chains: evm.length, pendingUregen: queued.toString() };
    console.log(`\nAXELAR'S OWN QUEUE (approved, not yet executed on the destination)`);
    line(`pending REGEN transfers, ${read.length} of ${evm.length} chains answered`, fmtRegen(queued));
  }
  console.log(`\nVERDICTS`);
  for (const [k, v] of Object.entries(r.verdicts)) console.log(`  ${v ? "HOLDS " : "FAILS "} ${k}`);
  console.log(`  BACKING: ${r.backing}`);
  if (r.unread.length) console.log(`  UNREAD: ${r.unread.join(", ")}. Their combined supply is bounded above by the L3 residual only if that residual is not negative; it is not a reading.`);
  console.log(`\nNOT A FINAL SNAPSHOT: Regen is ${chainState.value.activated ? "still ACTIVATED" : "deactivated"} on Axelar and ${cfg.regenChannel} is ${channel.value.state}. Balances can still move.`);

  record.finishedAt = new Date().toISOString();
  mkdirSync(OUT, { recursive: true });
  const body = JSON.stringify(record, null, 2) + "\n";
  const file = path.join(OUT, `reconciliation-regen-${regen.height}.json`);
  writeFileSync(file, body);
  console.log(`\nrecord: ${file}\nsha256: ${createHash("sha256").update(body).digest("hex")}`);
  if (r.backing === "SHORTFALL") process.exitCode = 3;
  else if (r.backing !== "BACKED" || !Object.values(r.verdicts).every(Boolean)) process.exitCode = 2;
}

main().catch((e) => { console.error(`STOPPED: ${e.message}`); process.exit(1); });
