// Checks a snapshot written by script/snapshot.mjs against historical chain
// state, holder by holder. Read only.
//
// The snapshot is rebuilt from Transfer logs and checks that balances sum to
// totalSupply. That check cannot see a missed ordinary transfer: A to B moves
// nothing in the sum and gives B's tokens to A. This reads balanceOf for
// every listed account at the snapshot block, from an RPC you choose (use a
// different operator than the one that served the logs), and requires:
//
//   1. the block hash on this RPC equals the one in summary.json
//   2. the Merkle root rebuilt from the listed values equals summary.root
//   3. every listed amount == balanceOf at that block (+ its migrator credit)
//   4. the confirmed balances sum to totalSupply, so no holder is missing
//
// Env: VERIFY_RPC_URL (required), SNAPSHOT_DIR (default snapshot), MIGRATOR, PARALLEL (default 4).
import { Contract, JsonRpcProvider, getAddress, id } from "ethers";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { readFileSync } from "node:fs";
import { checkSnapshot } from "./accounting.mjs";

const AXL_REGEN = "0x2e6c05f1f7d1f4eb9a088bf12257f1647682b754";
const { VERIFY_RPC_URL, SNAPSHOT_DIR = "snapshot", MIGRATOR } = process.env;
if (!VERIFY_RPC_URL) throw new Error("set VERIFY_RPC_URL to an RPC from a different operator than the one that built the snapshot");
const parallel = Number(process.env.PARALLEL ?? 4);
const read = (f) => JSON.parse(readFileSync(`${SNAPSHOT_DIR}/${f}`, "utf8"));
const summary = read("summary.json");
const dump = read("tree.json");
const contracts = read("contracts.json");

const rpc = new JsonRpcProvider(VERIFY_RPC_URL, summary.chainId, { staticNetwork: true, batchMaxCount: 1 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i === 8) throw e; await sleep(Math.min(500 * 2 ** i, 20000)); }
  }
}
const fail = (m) => { console.error(`FAILED: ${m}`); process.exit(1); };

// 1. Same block.
const block = await retry(() => rpc.getBlock(summary.block));
if (!block || block.hash !== summary.blockHash) fail(`block ${summary.block} is ${block?.hash} here, the snapshot says ${summary.blockHash}`);

// 2. The root is the root of exactly the listed values.
const tree = StandardMerkleTree.load(dump);
const values = [...tree.entries()].map(([, v]) => v);
if (values.some((v) => BigInt(v[0]) !== BigInt(summary.chainId))) fail("a leaf carries another chain id");
const rebuilt = StandardMerkleTree.of(values, ["uint256", "address", "uint256"]);
if (rebuilt.root !== summary.root || tree.root !== summary.root) fail(`root rebuilt from the values is ${rebuilt.root}, the summary says ${summary.root}`);

// 3 and 4. Every listed account against chain state.
const listed = [...values.map((v) => ({ account: getAddress(v[1]), amount: String(v[2]) })), ...contracts.map(([a, v]) => ({ account: getAddress(a), amount: String(v) }))];
const token = new Contract(AXL_REGEN, ["function balanceOf(address) view returns (uint256)", "function totalSupply() view returns (uint256)"], rpc);
const onChain = {};
for (let i = 0; i < listed.length; i += parallel) {
  const part = listed.slice(i, i + parallel);
  const got = await Promise.all(part.map((r) => retry(() => token.balanceOf(r.account, { blockTag: summary.block }))));
  part.forEach((r, k) => { onChain[r.account] = got[k].toString(); });
  if (i % 400 === 0) console.log(`  balanceOf ${Math.min(i + parallel, listed.length)}/${listed.length}`);
}
const totalSupply = (await retry(() => token.totalSupply({ blockTag: summary.block }))).toString();

const credits = {};
if (BigInt(summary.vaultBacked ?? "0") > 0n) {
  if (!MIGRATOR) fail("the snapshot carries migrator credits: set MIGRATOR so they can be read from its events");
  const dep = await retry(() => rpc.getLogs({ address: MIGRATOR, topics: [id("Deposited(address,uint256)")], fromBlock: 0, toBlock: summary.block }));
  for (const l of dep) { const a = getAddress("0x" + l.topics[1].slice(26)); credits[a] = (BigInt(credits[a] ?? "0") + BigInt(l.data)).toString(); }
}

const r = checkSnapshot({ listed, onChain, credits, totalSupply });
console.log({ block: summary.block, blockHash: summary.blockHash, listed: listed.length, listedSum: r.listedSum.toString(), chainSum: r.chainSum.toString(), totalSupply, creditSum: r.creditSum.toString(), mismatches: r.mismatches.length });
for (const m of r.mismatches.slice(0, 20)) console.log(`  MISMATCH ${m.account}: listed ${m.listed}, on chain ${m.onChain}, credit ${m.credit}`);
if (r.creditSum.toString() !== String(summary.vaultBacked ?? "0")) fail(`credits read ${r.creditSum}, the summary says ${summary.vaultBacked}`);
if (totalSupply !== summary.escrowBacked) fail(`totalSupply ${totalSupply}, the summary says escrowBacked ${summary.escrowBacked}`);
if (!r.ok) fail(!r.every_listed_balance_matches_chain ? `${r.mismatches.length} listed balance(s) differ from chain state` : "confirmed balances do not sum to totalSupply: a holder is missing");
console.log("VERIFIED: every listed balance equals chain state at the snapshot block, and no holder is missing");
