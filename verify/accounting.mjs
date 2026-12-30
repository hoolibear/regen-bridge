// Pure accounting for the axlREGEN exit reconciliation. No network, no clock.
// Every amount is a BigInt of uregen (6 decimals, the same unit on Regen,
// on Axelar and in every axlREGEN ERC-20). No floats anywhere.

export const big = (v) => {
  if (typeof v === "bigint") return v;
  if (typeof v !== "string" || !/^(0|[1-9][0-9]*)$/.test(v)) throw new Error(`not a canonical unsigned integer: ${JSON.stringify(v)}`);
  return BigInt(v);
};

export const fmtRegen = (u) => {
  const neg = u < 0n;
  const a = neg ? -u : u;
  const whole = (a / 1000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${whole}.${(a % 1000000n).toString().padStart(6, "0")}`;
};

/**
 * inputs:
 *   regen:  { escrowUregen, pendingOut: [{sequence, amountUregen|null}] }
 *   axelar: { voucherSupply, owners: [{address, amount}], evmEscrowAddress, pendingOut: [{sequence, amountUregen|null}] }
 *   evm:    [{ chain, totalSupply|null, finality, activated, sources: [] }]   (totalSupply null = the chain could not be read)
 *
 * The three layers and the identities between them:
 *   L1  Regen escrow (channel-48)            backs  Axelar voucher supply
 *   L2  Axelar voucher supply                ==     sum of every Axelar holder
 *   L3  Axelar's lock account for the voucher backs  sum of axlREGEN totalSupply on every EVM chain
 * L2 is an exact identity inside one block. L1 and L3 compare different
 * chains at different heights, so each has a residual. A residual is reported
 * as what it is (in transit, on a chain that could not be read, or
 * unexplained); it is never rounded away and never called surplus.
 */
export function reconcile(inputs) {
  const escrow = big(inputs.regen.escrowUregen);
  const supply = big(inputs.axelar.voucherSupply);

  // L2: holders sum to supply, no address twice.
  const seen = new Set();
  let ownersSum = 0n;
  let evmEscrow = null;
  const axelarAccounts = [];
  for (const o of inputs.axelar.owners) {
    if (seen.has(o.address)) throw new Error(`duplicate Axelar holder row: ${o.address}`);
    seen.add(o.address);
    const amt = big(o.amount);
    ownersSum += amt;
    if (o.address === inputs.axelar.evmEscrowAddress) evmEscrow = amt;
    else axelarAccounts.push({ address: o.address, amount: amt });
  }
  if (evmEscrow === null) throw new Error(`EVM escrow account ${inputs.axelar.evmEscrowAddress} is not among the Axelar holders`);
  const l2Holds = ownersSum === supply;

  // L3: EVM supplies, one row per chain, no chain twice.
  const chains = new Set();
  let evmSum = 0n;
  let evmSumInactive = 0n;
  let allFinalized = true;
  let allTwoSources = true;
  const unread = [];
  for (const c of inputs.evm) {
    const key = c.chain.toLowerCase();
    if (chains.has(key)) throw new Error(`duplicate EVM chain row: ${c.chain}`);
    chains.add(key);
    if (c.totalSupply == null) { unread.push(c.chain); continue; }
    const s = big(c.totalSupply);
    evmSum += s;
    if (c.activated === false) evmSumInactive += s;
    if (c.finality !== "finalized") allFinalized = false;
    if ((c.sources ?? []).length < 2) allTwoSources = false;
  }

  const sumKnown = (rows) => rows.reduce((a, r) => (r.amountUregen == null ? a : a + big(r.amountUregen)), 0n);
  const unknownCount = (rows) => rows.filter((r) => r.amountUregen == null).length;

  // L1 residual: escrow minus voucher supply. A packet sent from Regen and not
  // yet received has escrowed on Regen without minting on Axelar. A packet
  // sent from Axelar and not yet received has burned on Axelar without
  // releasing on Regen. Both make escrow > supply.
  const l1Residual = escrow - supply;
  const l1Explained = sumKnown(inputs.regen.pendingOut) + sumKnown(inputs.axelar.pendingOut);
  const l1Unresolved = l1Residual - l1Explained;
  const l1UnknownPackets = unknownCount(inputs.regen.pendingOut) + unknownCount(inputs.axelar.pendingOut);

  // L3 residual: Axelar's lock account minus what was read on EVM chains. It
  // is on a chain that could not be read, or it is a transfer that locked on
  // Axelar and never became a token (or burned a token and never unlocked).
  // It has an owner somewhere until shown otherwise.
  const l3Residual = evmEscrow - evmSum;

  const axelarAccountsSum = axelarAccounts.reduce((a, r) => a + r.amount, 0n);

  // Obligations by where the claim lives. These four lines partition the
  // Regen escrow exactly (their sum equals it whenever L2 holds), so nothing
  // can be counted twice.
  const partition = {
    evmCirculatingRead: evmSum,
    axelarEvmEscrowNotReadOnEvm: l3Residual,
    axelarAccounts: axelarAccountsSum,
    regenEscrowNotOnAxelar: l1Residual,
  };
  const partitionSum = partition.evmCirculatingRead + partition.axelarEvmEscrowNotReadOnEvm + partition.axelarAccounts + partition.regenEscrowNotOnAxelar;

  const verdicts = {
    l2_axelar_holders_sum_to_supply: l2Holds,
    partition_sums_to_escrow: l2Holds && partitionSum === escrow,
    escrow_covers_voucher_supply: l1Residual >= 0n,
    evm_escrow_covers_evm_supply_read: l3Residual >= 0n,
    l1_fully_explained: l1Unresolved === 0n && l1UnknownPackets === 0,
    every_evm_chain_read: unread.length === 0,
    every_evm_read_finalized: allFinalized,
    every_evm_read_has_two_sources: allTwoSources,
  };
  // A backing shortfall anywhere is the one condition that must stop a rescue.
  // SHORTFALL is certain as soon as one layer fails; BACKED needs every chain read.
  const shortfall = !l2Holds || l1Residual < 0n || l3Residual < 0n;
  // BACKED also needs every EVM read to be final and seen by two sources: one
  // node at a recent block is a reading, not a proof.
  const backing = shortfall ? "SHORTFALL" : unread.length || !allFinalized || !allTwoSources ? "UNDETERMINED" : "BACKED";

  return {
    escrow, supply, ownersSum, evmEscrow, evmSum, evmSumInactive, axelarAccounts, axelarAccountsSum, unread,
    l1Residual, l1Explained, l1Unresolved, l1UnknownPackets, l3Residual,
    partition, partitionSum, verdicts, backing,
  };
}

/**
 * A holder list against historical chain state, holder by holder.
 *
 * A list rebuilt from Transfer logs can pass "balances sum to totalSupply"
 * and still be wrong: a missed transfer from A to B leaves the sum intact and
 * gives B's tokens to A. So every listed amount is compared with balanceOf at
 * the snapshot block, read from a different source than the logs.
 *
 *   listed:   [{ account, amount }]        the list (wallets and contracts together)
 *   onChain:  { account: balanceOf }       at the snapshot block
 *   credits:  { account: amount }          off-chain credits added to the list (migrator deposits), optional
 *   totalSupply                            at the same block
 *
 * Completeness follows from two facts checked here: every listed account's
 * on-chain balance is confirmed, and those confirmed balances already sum to
 * totalSupply. Balances cannot be negative, so no unlisted account can hold
 * anything.
 */
export function checkSnapshot({ listed, onChain, credits = {}, totalSupply }) {
  const lc = (x) => x.toLowerCase();
  const chain = new Map(Object.entries(onChain).map(([k, v]) => [lc(k), big(v)]));
  const cred = new Map(Object.entries(credits).map(([k, v]) => [lc(k), big(v)]));
  const seen = new Set();
  const mismatches = [];
  let chainSum = 0n;
  let listedSum = 0n;
  let creditSum = 0n;
  for (const row of listed) {
    const k = lc(row.account);
    if (seen.has(k)) throw new Error(`account listed twice: ${row.account}`);
    seen.add(k);
    if (!chain.has(k)) throw new Error(`no on-chain balance was read for ${row.account}`);
    const amount = big(row.amount);
    const bal = chain.get(k);
    const c = cred.get(k) ?? 0n;
    listedSum += amount;
    chainSum += bal;
    creditSum += c;
    if (amount !== bal + c) mismatches.push({ account: row.account, listed: amount, onChain: bal, credit: c });
  }
  for (const k of cred.keys()) if (!seen.has(k)) throw new Error(`credit for an account that is not listed: ${k}`);
  const supply = big(totalSupply);
  return {
    listedSum, chainSum, creditSum, mismatches,
    every_listed_balance_matches_chain: mismatches.length === 0,
    no_holder_missing: chainSum === supply,
    ok: mismatches.length === 0 && chainSum === supply && listedSum === supply + creditSum,
  };
}

/**
 * A set of per-chain snapshots against ONE reconciliation record, so the same
 * entitlement cannot be counted on two networks.
 *
 * axlREGEN can move between EVM chains through Axelar without touching Regen
 * (axelar-core x/nexus/keeper/transfer.go EnqueueTransfer checks only that the
 * asset is registered on the sending and the receiving chain). Snapshots taken
 * chain by chain at unrelated moments can therefore each be correct and
 * together pay one token twice. The set is consistent only when every chain
 * that holds supply has exactly one snapshot, each snapshot is of the very
 * block the reconciliation read (same hash), its total is that block's
 * totalSupply, and the reconciliation itself is final and backed.
 *
 *   record:     a reconcile.mjs record (evm rows with blockHash and totalSupply)
 *   snapshots:  [{ chainId, blockHash, escrowBacked }]
 */
export function checkSnapshotSet(record, snapshots) {
  const problems = [];
  if (record.final !== true) problems.push("the reconciliation is not final: the route was still open when it was read");
  if (!record.result || record.result.backing !== "BACKED") problems.push(`the reconciliation is not BACKED (${record.result?.backing ?? "no result"})`);
  const byChain = new Map();
  for (const s of snapshots) {
    if (byChain.has(s.chainId)) problems.push(`two snapshots for chain ${s.chainId}`);
    byChain.set(s.chainId, s);
  }
  let total = 0n;
  for (const row of record.evm) {
    if (row.totalSupply == null) { problems.push(`${row.chain} was not read`); continue; }
    const supply = big(row.totalSupply);
    const s = byChain.get(row.chainId);
    byChain.delete(row.chainId);
    if (!s) { if (supply > 0n) problems.push(`${row.chain} holds ${supply} and has no snapshot`); continue; }
    if (String(s.blockHash).toLowerCase() !== String(row.blockHash).toLowerCase()) problems.push(`${row.chain}: snapshot block ${s.blockHash} is not the block the reconciliation read (${row.blockHash})`);
    if (big(s.escrowBacked) !== supply) problems.push(`${row.chain}: snapshot total ${s.escrowBacked} != totalSupply ${supply}`);
    total += big(s.escrowBacked);
  }
  for (const id of byChain.keys()) problems.push(`snapshot for chain ${id}, which the reconciliation does not carry`);
  const lock = record.result ? big(record.result.evmEscrow) : null;
  if (lock !== null && total > lock) problems.push(`snapshots total ${total}, more than Axelar's lock account holds (${lock})`);
  return { total, problems, ok: problems.length === 0 };
}

/**
 * A release of escrowed REGEN by a Regen Ledger upgrade, checked from two
 * readings: one at the last height before the upgrade and one at the upgrade
 * height. Every line is an exact equality.
 *
 *   pre, post: { totalSupplyUregen, ibcTotalEscrowAllChannelsUregen,
 *                escrows: { channelId: uregen }, recipientUregen }
 *   channel:   the one channel allowed to change ("channel-48")
 *   amount:    the amount the proposal named
 *   issued:    replacement tokens minted against it on the other side
 */
export function checkRelease({ pre, post, channel, amount, issued }) {
  const x = big(amount);
  const problems = [];
  const eq = (label, got, want) => { if (got !== want) problems.push(`${label}: ${got}, expected ${want}`); };
  eq("native supply must not change", big(post.totalSupplyUregen), big(pre.totalSupplyUregen));
  eq(`${channel} escrow must fall by exactly the amount`, big(post.escrows[channel] ?? "0"), big(pre.escrows[channel] ?? "0") - x);
  eq("the transfer module's total_escrow counter must fall by exactly the amount", big(post.ibcTotalEscrowAllChannelsUregen), big(pre.ibcTotalEscrowAllChannelsUregen) - x);
  eq("the recipient must receive exactly the amount", big(post.recipientUregen), big(pre.recipientUregen) + x);
  const ids = new Set([...Object.keys(pre.escrows), ...Object.keys(post.escrows)]);
  for (const id of ids) if (id !== channel) eq(`${id} escrow must not change`, big(post.escrows[id] ?? "0"), big(pre.escrows[id] ?? "0"));
  eq("replacement issuance must equal the amount", big(issued), x);
  if (x > big(pre.escrows[channel] ?? "0")) problems.push("the amount exceeds what the channel escrow held");
  return { problems, ok: problems.length === 0 };
}

/** The counter the transfer module keeps must equal the escrow accounts it describes. */
export function checkEscrowCounter(escrows, counter) {
  const sum = Object.values(escrows).reduce((s, v) => s + big(v), 0n);
  return { sum, counter: big(counter), difference: sum - big(counter), ok: sum === big(counter) };
}

/** JSON-safe copy: every BigInt becomes a decimal string. */
export function toJson(v) {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(toJson);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
  return v;
}
