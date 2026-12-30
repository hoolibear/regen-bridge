// node --test accounting.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { big, checkEscrowCounter, checkRelease, checkSnapshot, checkSnapshotSet, fmtRegen, reconcile, toJson } from "./accounting.mjs";

const ESC = "axelar1escrow";
const base = () => ({
  regen: { escrowUregen: "1000", pendingOut: [] },
  axelar: { voucherSupply: "1000", evmEscrowAddress: ESC, pendingOut: [], owners: [{ address: ESC, amount: "900" }, { address: "axelar1user", amount: "100" }] },
  evm: [
    { chain: "base", totalSupply: "700", finality: "finalized", activated: true, sources: ["a", "b"] },
    { chain: "celo", totalSupply: "200", finality: "finalized", activated: true, sources: ["a", "b"] },
  ],
});

test("a balanced book is BACKED and the partition sums to the escrow", () => {
  const r = reconcile(base());
  assert.equal(r.backing, "BACKED");
  assert.equal(r.partitionSum, 1000n);
  assert.equal(r.partition.evmCirculatingRead, 900n);
  assert.equal(r.partition.axelarAccounts, 100n);
  assert.ok(Object.values(r.verdicts).every(Boolean));
});

test("one unit more on an EVM chain than Axelar escrows is a SHORTFALL", () => {
  const i = base();
  i.evm[0].totalSupply = "701";
  const r = reconcile(i);
  assert.equal(r.l3Residual, -1n);
  assert.equal(r.backing, "SHORTFALL");
});

test("voucher supply above the Regen escrow is a SHORTFALL", () => {
  const i = base();
  i.regen.escrowUregen = "999";
  assert.equal(reconcile(i).backing, "SHORTFALL");
});

test("holders that do not sum to supply fail L2 and are a SHORTFALL", () => {
  const i = base();
  i.axelar.owners[1].amount = "99";
  const r = reconcile(i);
  assert.equal(r.verdicts.l2_axelar_holders_sum_to_supply, false);
  assert.equal(r.backing, "SHORTFALL");
});

test("escrow above supply is a residual, explained only by pending packets of known size", () => {
  const i = base();
  i.regen.escrowUregen = "1010";
  i.regen.pendingOut = [{ sequence: "7", amountUregen: "6" }];
  i.axelar.pendingOut = [{ sequence: "9", amountUregen: null }];
  const r = reconcile(i);
  assert.equal(r.l1Residual, 10n);
  assert.equal(r.l1Explained, 6n);
  assert.equal(r.l1Unresolved, 4n);
  assert.equal(r.l1UnknownPackets, 1);
  assert.equal(r.verdicts.l1_fully_explained, false);
  assert.equal(r.backing, "BACKED"); // over-backed is not a shortfall, and it is not surplus either
  assert.equal(r.partitionSum, 1010n);
});

test("an unread chain makes backing UNDETERMINED, never BACKED", () => {
  const i = base();
  i.evm[1].totalSupply = null;
  const r = reconcile(i);
  assert.deepEqual(r.unread, ["celo"]);
  assert.equal(r.backing, "UNDETERMINED");
  assert.equal(r.l3Residual, 200n);
  assert.equal(r.partitionSum, 1000n);
});

test("the same chain or the same holder twice is refused, so nothing is double counted", () => {
  const a = base();
  a.evm.push({ ...a.evm[0], chain: "Base" });
  assert.throws(() => reconcile(a), /duplicate EVM chain/);
  const b = base();
  b.axelar.owners.push({ ...b.axelar.owners[1] });
  assert.throws(() => reconcile(b), /duplicate Axelar holder/);
});

test("the EVM escrow account must be a holder", () => {
  const i = base();
  i.axelar.evmEscrowAddress = "axelar1other";
  assert.throws(() => reconcile(i), /not among the Axelar holders/);
});

test("amounts must be canonical integer strings: no floats, no signs, no exponents", () => {
  for (const bad of ["1.5", "-1", "1e6", "01", "", " 1", 5, null]) assert.throws(() => big(bad), /canonical/);
  assert.equal(big("0"), 0n);
  assert.equal(big("22583801426760"), 22583801426760n);
});

test("a single-source or non-finalized read is flagged, not hidden", () => {
  const i = base();
  i.evm[0].sources = ["a"];
  i.evm[1].finality = "depth-900";
  const r = reconcile(i);
  assert.equal(r.verdicts.every_evm_read_has_two_sources, false);
  assert.equal(r.verdicts.every_evm_read_finalized, false);
});

test("formatting is exact at 6 decimals and JSON carries strings", () => {
  assert.equal(fmtRegen(22583801426760n), "22,583,801.426760");
  assert.equal(fmtRegen(4n), "0.000004");
  assert.equal(fmtRegen(-1n), "-0.000001");
  assert.deepEqual(toJson({ a: 1n, b: [2n] }), { a: "1", b: ["2"] });
});

// ── holder list against chain state ─────────────────────────
const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";

test("a list that matches chain state holder by holder passes", () => {
  const r = checkSnapshot({ listed: [{ account: A, amount: "60" }, { account: B, amount: "40" }], onChain: { [A]: "60", [B]: "40" }, totalSupply: "100" });
  assert.ok(r.ok);
});

test("a missed A-to-B transfer keeps the sum and is still caught", () => {
  // Chain truth is A 60, B 40. The log replay missed a transfer of 10 from A to B,
  // so the list says A 70, B 30. The aggregate check (70 + 30 == 100) passes.
  const listed = [{ account: A, amount: "70" }, { account: B, amount: "30" }];
  assert.equal(listed.reduce((t, x) => t + BigInt(x.amount), 0n), 100n);
  const r = checkSnapshot({ listed, onChain: { [A]: "60", [B]: "40" }, totalSupply: "100" });
  assert.equal(r.ok, false);
  assert.equal(r.every_listed_balance_matches_chain, false);
  assert.equal(r.mismatches.length, 2);
});

test("a holder left off the list is caught by the confirmed balances not reaching supply", () => {
  const r = checkSnapshot({ listed: [{ account: A, amount: "60" }], onChain: { [A]: "60" }, totalSupply: "100" });
  assert.equal(r.no_holder_missing, false);
  assert.equal(r.ok, false);
});

test("migrator credits are allowed only as named credits, and only for listed accounts", () => {
  const ok = checkSnapshot({ listed: [{ account: A, amount: "65" }, { account: B, amount: "40" }], onChain: { [A]: "60", [B]: "40" }, credits: { [A]: "5" }, totalSupply: "100" });
  assert.ok(ok.ok);
  assert.equal(ok.creditSum, 5n);
  assert.throws(() => checkSnapshot({ listed: [{ account: A, amount: "100" }], onChain: { [A]: "100" }, credits: { [B]: "5" }, totalSupply: "100" }), /not listed/);
  assert.throws(() => checkSnapshot({ listed: [{ account: A, amount: "1" }, { account: A.toUpperCase().replace("0X", "0x"), amount: "1" }], onChain: { [A]: "1" }, totalSupply: "1" }), /listed twice/);
});

// ── one reconciliation, many snapshots ──────────────────────
const finalRecord = () => ({
  final: true,
  result: { backing: "BACKED", evmEscrow: "900" },
  evm: [
    { chain: "base", chainId: 8453, blockHash: "0xb1", totalSupply: "700" },
    { chain: "celo", chainId: 42220, blockHash: "0xc1", totalSupply: "200" },
    { chain: "kava", chainId: 2222, blockHash: "0xk1", totalSupply: "0" },
  ],
});
const goodSet = () => [{ chainId: 8453, blockHash: "0xB1", escrowBacked: "700" }, { chainId: 42220, blockHash: "0xc1", escrowBacked: "200" }];

test("snapshots of the very blocks one final reconciliation read are consistent", () => {
  const r = checkSnapshotSet(finalRecord(), goodSet());
  assert.deepEqual(r.problems, []);
  assert.equal(r.total, 900n);
});

test("a snapshot from another block is refused: the token could have crossed chains in between", () => {
  const set = goodSet();
  set[1].blockHash = "0xc2";
  assert.match(checkSnapshotSet(finalRecord(), set).problems.join("|"), /not the block the reconciliation read/);
});

test("a chain with supply and no snapshot, a chain twice, and an open route are each refused", () => {
  assert.match(checkSnapshotSet(finalRecord(), [goodSet()[0]]).problems.join("|"), /celo holds 200 and has no snapshot/);
  assert.match(checkSnapshotSet(finalRecord(), [...goodSet(), goodSet()[0]]).problems.join("|"), /two snapshots for chain 8453/);
  const open = finalRecord();
  open.final = false;
  assert.match(checkSnapshotSet(open, goodSet()).problems.join("|"), /not final/);
});

test("a snapshot total that is not that block's supply is refused", () => {
  const set = goodSet();
  set[0].escrowBacked = "701";
  assert.match(checkSnapshotSet(finalRecord(), set).problems.join("|"), /snapshot total 701 != totalSupply 700/);
});

// ── the ledger-side release ─────────────────────────────────
const pre = () => ({ totalSupplyUregen: "10000", ibcTotalEscrowAllChannelsUregen: "3000", escrows: { "channel-48": "2000", "channel-1": "1000" }, recipientUregen: "0" });
const postOf = (o = {}) => ({ totalSupplyUregen: "10000", ibcTotalEscrowAllChannelsUregen: "2300", escrows: { "channel-48": "1300", "channel-1": "1000" }, recipientUregen: "700", ...o });

test("a clean release of 700 passes every line", () => {
  assert.deepEqual(checkRelease({ pre: pre(), post: postOf(), channel: "channel-48", amount: "700", issued: "700" }).problems, []);
});

test("a release that leaves the module counter untouched is caught", () => {
  const r = checkRelease({ pre: pre(), post: postOf({ ibcTotalEscrowAllChannelsUregen: "3000" }), channel: "channel-48", amount: "700", issued: "700" });
  assert.match(r.problems.join("|"), /total_escrow counter must fall/);
});

test("a release that touches another channel, mints, or burns is caught", () => {
  assert.match(checkRelease({ pre: pre(), post: postOf({ escrows: { "channel-48": "1300", "channel-1": "999" } }), channel: "channel-48", amount: "700", issued: "700" }).problems.join("|"), /channel-1 escrow must not change/);
  assert.match(checkRelease({ pre: pre(), post: postOf({ totalSupplyUregen: "10700" }), channel: "channel-48", amount: "700", issued: "700" }).problems.join("|"), /native supply must not change/);
  assert.match(checkRelease({ pre: pre(), post: postOf({ escrows: { "channel-1": "1000" } }), channel: "channel-48", amount: "700", issued: "700" }).problems.join("|"), /channel-48 escrow must fall by exactly/);
});

test("replacement issuance one unit off the release is caught", () => {
  assert.match(checkRelease({ pre: pre(), post: postOf(), channel: "channel-48", amount: "700", issued: "701" }).problems.join("|"), /replacement issuance must equal/);
});

test("the module counter is compared with the escrow accounts exactly", () => {
  assert.ok(checkEscrowCounter({ a: "5", b: "7" }, "12").ok);
  const off = checkEscrowCounter({ a: "5", b: "7" }, "13");
  assert.equal(off.ok, false);
  assert.equal(off.difference, -1n);
});
