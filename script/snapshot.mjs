// Builds the airdrop list: axlREGEN balances at one Base block, plus migrator deposits.
// Read only. Env: RPC_URL, SNAPSHOT_BLOCK, optional MIGRATOR.
// Before using the result, check every migrator deposit reached the vault on Regen.
import { Contract, JsonRpcProvider, ZeroAddress, getAddress, id } from "ethers";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { mkdirSync, writeFileSync } from "node:fs";

const TOKEN = "0x2e6c05f1f7d1f4eb9a088bf12257f1647682b754";
const { RPC_URL = "https://mainnet.base.org", SNAPSHOT_BLOCK, MIGRATOR } = process.env;
const rpc = new JsonRpcProvider(RPC_URL, 8453, { staticNetwork: true, batchMaxCount: 1 });
const token = new Contract(TOKEN, ["function totalSupply() view returns (uint256)"], rpc);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i === 10) throw e; await sleep(Math.min(500 * 2 ** i, 30000)); }
  }
}

// Only a finalized block can be a snapshot: anything newer can still be reorganised, and
// the list has to be the same for everyone who rebuilds it. The block hash is recorded so
// a rebuild can prove it read the same block.
const finalized = await retry(() => rpc.getBlock("finalized"));
const end = SNAPSHOT_BLOCK ? Number(SNAPSHOT_BLOCK) : finalized.number;
if (end > finalized.number) throw new Error(`block ${end} is not finalized yet (finalized is ${finalized.number})`);
const endBlock = await retry(() => rpc.getBlock(end));

// First block where the token has code.
let lo = 0, hi = end;
while (lo < hi) {
  const mid = (lo + hi) >> 1;
  if ((await retry(() => rpc.getCode(TOKEN, mid))) === "0x") lo = mid + 1; else hi = mid;
}

async function logs(address, topic) {
  const out = [];
  // Public RPCs rate limit. A keyed RPC_URL can take a higher PARALLEL.
  const step = 9999, parallel = Number(process.env.PARALLEL ?? 1);
  for (let from = lo; from <= end; from += step * parallel) {
    const jobs = [];
    for (let i = 0; i < parallel; i++) {
      const a = from + i * step;
      if (a <= end) jobs.push(retry(() => rpc.getLogs({ address, topics: [topic], fromBlock: a, toBlock: Math.min(a + step - 1, end) })));
    }
    for (const r of await Promise.all(jobs)) out.push(...r);
    await sleep(150);
  }
  return out;
}

const addr = (t) => getAddress("0x" + t.slice(26));
const bal = new Map();
const add = (a, v) => bal.set(a, (bal.get(a) ?? 0n) + v);

for (const l of await logs(TOKEN, id("Transfer(address,address,uint256)"))) {
  const [from, to, v] = [addr(l.topics[1]), addr(l.topics[2]), BigInt(l.data)];
  if (from !== ZeroAddress) add(from, -v);
  if (to !== ZeroAddress) add(to, v);
}

const supply = await retry(() => token.totalSupply({ blockTag: end }));
const sum = [...bal.values()].reduce((s, v) => s + v, 0n);
if (sum !== supply) throw new Error(`balances ${sum} != totalSupply ${supply}: logs incomplete`);

// Migrator deposits already left Base and their REGEN already left the escrow for the
// vault. They are a second source of backing, so they are counted apart: the escrow may
// release the on-chain total and nothing more.
let migratorCredits = 0n;
if (MIGRATOR) {
  for (const l of await logs(MIGRATOR, id("Deposited(address,uint256)"))) {
    add(addr(l.topics[1]), BigInt(l.data));
    migratorCredits += BigInt(l.data);
  }
}

const eoas = [], contracts = [];
for (const [a, v] of [...bal].filter(([, v]) => v > 0n).sort((x, y) => (y[1] > x[1] ? 1 : -1))) {
  const code = await retry(() => rpc.getCode(a, end));
  // 0xef0100 is an EIP-7702 delegated wallet: still a user's own address.
  const isContract = code !== "0x" && !code.startsWith("0xef0100");
  (isContract || /^0x0{36}dead$/i.test(a) ? contracts : eoas).push([a, v.toString()]);
}

const total = (rows) => rows.reduce((s, [, v]) => s + BigInt(v), 0n).toString();
// The chain id is the first field of every leaf, matching RegenAirdrop.claim.
const tree = StandardMerkleTree.of(eoas.map(([a, v]) => [8453, a, v]), ["uint256", "address", "uint256"]);
// Nothing is written unless the list equals the two sources of backing exactly.
const listed = BigInt(total(eoas)) + BigInt(total(contracts));
if (listed !== supply + migratorCredits) throw new Error(`listed ${listed} != supply ${supply} + migrator credits ${migratorCredits}`);
mkdirSync("snapshot", { recursive: true });
writeFileSync("snapshot/tree.json", JSON.stringify(tree.dump()));
writeFileSync("snapshot/contracts.json", JSON.stringify(contracts, null, 2));
const summary = {
  chainId: 8453, block: end, blockHash: endBlock.hash, supply: supply.toString(), root: tree.root,
  wallets: eoas.length, walletTotal: total(eoas), contracts: contracts.length, contractTotal: total(contracts),
  // Backing by source. escrowBacked is the most the Regen escrow may release for this list.
  escrowBacked: supply.toString(), vaultBacked: migratorCredits.toString(),
  // The tree holds wallets only, so the airdrop is funded with walletTotal and nothing more:
  // it has no way to pay out or return anything else.
  airdropFunding: total(eoas),
};
// This list comes from logs. Before anyone uses it, run verify/verify-snapshot.mjs against
// an RPC from another operator: it checks every balance against chain state at this block.
writeFileSync("snapshot/summary.json", JSON.stringify(summary, null, 2));
console.log(summary);
