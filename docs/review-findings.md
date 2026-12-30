# Independent review of the rescue draft

Reviewed: commit `dfc8649` (the first draft). Read against live chain state on
2026-12-30, Axelar proposals 514 and 515 as recorded on axelar-dojo-1, Regen
Ledger v7.5.0 (ibc-go v10.5.0), axelar-core `main`, and the forum thread
[779](https://forum.regen.network/t/what-axelars-exit-means-for-axlregen-on-base-and-celo/779).

Nothing here proposes a different bridge. Every item is a defect in the draft
with a test, or a precondition the governance text should carry. The numbers
come from `verify/reconcile.mjs`; rerun it rather than trust them.

## What the escrow owes today

Regen height 30480468, Axelar height 40035969
(`verify/records/`, sha256 `ee57e969489092c91a3a6fa632de0acd25af4180845c0741adc8d1bf7eae0195`).
Integers, no rounding. **A reading, not a snapshot:** the route is open and
these move.

| Where the claim lives | REGEN |
|---|---:|
| axlREGEN on Base | 18,665,554.674458 |
| axlREGEN on Celo | 2,601,915.081920 |
| axlREGEN on Polygon | 799,569.853607 |
| axlREGEN on Fantom, BNB, Arbitrum, Optimism | 264.689169 |
| Vouchers held by 13 Axelar accounts | 14,410.748851 |
| In Axelar's lock account, matching no token on any chain read | 502,086.378751 |
| In the Regen escrow with no voucher on Axelar | 0.000004 |
| **Regen escrow, channel-48** | **22,583,801.426760** |

How firm each line is:

- Regen and Axelar: one pinned height each, three operators agreeing. Firm.
- Base, Celo, BNB and seven of the zero chains: finalized block, two or more
  RPCs agreeing.
- Arbitrum, Optimism, Moonbeam and Mantle: finalized block, one RPC. Polygon:
  one RPC, twelve blocks behind the head. Fantom: two RPCs, twelve behind the head. Public
  nodes do not serve state at those chains' finalized blocks; a keyed archive
  RPC closes this.
- Blast: deactivated on Axelar, no public RPC answered. Unread.
- The script therefore reports backing as `UNDETERMINED` and exits 2. That is
  the correct answer today, not a failure of the run.

What it shows:

- Axelar registers axlREGEN on **17 EVM chains**, not four. Seven hold supply,
  nine read zero, one is unread.
- The gap reported on the forum (about 25.8M escrowed against 24.5M on four
  chains) is Polygon plus the unresolved line below. It is **not surplus**.
- **502,086.378751 REGEN is unexplained.** It sits in Axelar's lock account
  for the voucher (`GetEscrowAddress(denom)` in axelar-core `x/nexus`: Axelar
  locks the voucher there when REGEN is routed onward and unlocks it on the
  way back) and no axlREGEN on a chain we could read corresponds to it.
  Axelar's own queue of approved-but-unexecuted transfers shows no REGEN for
  any of the 17 chains (an empty answer for a deactivated chain such as
  Blast or Moonbeam proves little).
  Possibilities include: supply on Blast; a mint Axelar approved that nobody
  executed on the destination, which is still a live claim; tokens burned on
  an EVM chain whose message never completed, which may still be
  completable. Until Axelar says which, it is an obligation with an unknown
  owner, and no upgrade should treat it as free.
- Regen's transfer module is internally exact: the escrow accounts of all 21
  channels that hold REGEN sum to the module's `total_escrow` counter,
  35,982,128.023853, to the unit.
- The escrow fell from about 25.83M on December 15 to 22.58M: holders are
  going home.

## Defects in the draft, with tests

### F1. With a prefunded airdrop the draft doubles supply (fixed here)

`src/RegenAirdrop.sol` line 34 at `dfc8649` calls `token.mint`. The thread
later settled (two posts, December 29) on the bridge minting the rescued
amount once, to the airdrop contract. Under that flow the draft airdrop
cannot pay without its own minting right, and once it has one it mints the
snapshot a second time: supply ends at twice the locked REGEN and the
prefunded half can never leave the airdrop.

Fix: the airdrop holds no minting right and transfers what it was given.
It has no way to return a surplus, so it must be funded with the **wallet
total** only (`airdropFunding` in the snapshot summary), not the whole
snapshot. Test: `test_F1_claimsNeverChangeSupply`.

### F2. The cap is per airdrop, not per token (fixed here)

In the draft, a second `RegenAirdrop` over the same root, once granted
minting, mints the whole snapshot again. A prefunded airdrop pays nothing
unless someone funds it. Test: `test_F2_secondAirdropOverSameRootPaysNothing`.

### F3. The token admin can mint without backing (open)

`src/BridgedRegen.sol` lines 12 to 22: `DEFAULT_ADMIN_ROLE` can grant
`MINTER_ROLE` to any address at any time and a minter has no ceiling. One
key decides whether supply equals locked REGEN. Once the bridge address is
known, set the minter once and renounce the admin role in the same
transaction, or make the minter an immutable constructor argument. Left open
because it depends on the bridge. Test:
`test_F3_open_adminCanMintWithoutBacking` documents it and should be inverted
when it is fixed.

### F4. A proof is valid on every chain (fixed here)

The leaf was `(account, amount)`. The same list and proofs pay on any chain
and in any airdrop built on that root, once that airdrop can pay. The leaf is
now `(chainId, account, amount)`; `script/snapshot.mjs` builds the same leaf.
Test: `test_F4_proofFromAnotherChainFails`.

### F5. Migrator credits were added to the escrow's bill (fixed here)

`script/snapshot.mjs` lines 59 to 63 at `dfc8649` add every `Deposited`
amount to the list after the supply check. Those tokens were already burned
on Base and their REGEN already left the escrow for the vault. A cap "equal
to the snapshot total" would pull that amount out of the escrow a second
time, out of the share that backs Celo and Polygon holders. The summary now
reports `escrowBacked` (on-chain supply at the block, the most the escrow may
release) and `vaultBacked` (migrator credits) apart, and writes nothing
unless the list equals their sum.

Still open in the migrator: a `Deposited` event is a credit before anything
proves the REGEN reached the vault, the deadline is fixed at deploy and can
outlive the route, and a call the gateway accepts but Axelar never delivers
burns the depositor's tokens with no path back. Each credit needs a matching
receipt on Regen before it enters a list.

### F6. The snapshot block was not final or pinned (fixed here)

Line 20 at `dfc8649` used the head minus 100 and recorded no block hash. The
script now refuses a block newer than the chain's finalized block and writes
the block hash, so two people can prove they read the same block.

### F7. The supply check cannot see a wrong owner (check added)

The snapshot replays `Transfer` logs and requires the balances to sum to
`totalSupply`. A transfer from A to B that an RPC drops from a log page moves
nothing in that sum: the list still balances and B's tokens are paid to A.
Mints and burns are caught; ordinary transfers are not.

`verify/verify-snapshot.mjs` reads `balanceOf` at the snapshot block for
every listed account, from an RPC of a different operator than the one that
served the logs, and requires every amount to match and the confirmed
balances to reach `totalSupply` (which proves no holder is missing). It also
rebuilds the Merkle root from the listed values. Tests in
`verify/accounting.test.mjs`: "a missed A-to-B transfer keeps the sum and is
still caught", "a holder left off the list is caught".
The check is proven on fixtures only so far. Running it on a full Base list
needs an archive RPC that serves `balanceOf` at the snapshot block; do that
on the final snapshot, before the root is used.

### F8. Replay protection must be permanent on both sides

The airdrop's is: `claimed` is contract storage and never expires
(`test_replayIsRefusedForever`, ten years on). The bridge that mints against
locked REGEN is not written yet. Its record of what it has already minted
for must be the same kind of thing: permanent state keyed by the Regen
transaction or packet, never a cache with a lifetime. A key that expires
after a day turns an old lock message into a second mint.

## Preconditions the governance text should carry

Items 2 and 5 are already in the draft's governance text in outline; this
makes them exact.

1. **Close the channel in the upgrade. Do not rely on Axelar.** Proposal 514
   has no messages and executes nothing. No shutdown proposal for Regen
   exists yet. The one follow-up so far (515, Scroll, still in voting) would
   pause and later brick an EVM gateway; nothing in that pattern closes
   `channel-48`. If the upgrade moves REGEN out of escrow while the channel
   can still deliver a packet, the vouchers that remain are under-backed. The
   draft says "or the upgrade itself closes channel-48". It should say "and".
2. **Account for the two open packet commitments first.** Sequence 58 on
   Regen `channel-48` and sequence 2597 on Axelar `channel-29` are still
   committed. Their contents could not be recovered from three public nodes
   on either side. If either carries REGEN, its acknowledgement or timeout
   moves the escrow.
3. **One reconciliation, every chain, same blocks.** axlREGEN can cross from
   one EVM chain to another through Axelar without touching Regen:
   `EnqueueTransfer` (axelar-core `x/nexus/keeper/transfer.go`) checks only
   that the asset is registered on the sending and the receiving chain, and
   the EVM module checks that those two chains are active. Deactivating
   Regen changes neither. (Read at `main`; Axelar should confirm for the
   deployed version, and say whether the asset will be deregistered.) So a
   Base snapshot can be followed by a move to Celo or Polygon and a second
   claim there. Snapshots are safe together only when every chain with
   supply is snapshotted at the very blocks one final, backed reconciliation
   read, after movement between chains is impossible. `checkSnapshotSet` in
   `verify/accounting.mjs` is that test. The alternative is to pay only
   against surrendered tokens.
4. **Bound the release by the reconciliation, not by a holder list.** The
   amount moved must not exceed the Base supply at the snapshot block, and
   the remaining escrow must still cover every other line in the table
   above, the unexplained 502,086 included.
5. **Prove the release on the ledger, line by line.** ibc-go v10.5.0 keeps a
   `total_escrow` counter per denom. `Keeper.UnescrowCoin` moves the coins
   and lowers the counter together; a raw bank send from the escrow account
   leaves the counter high unless the handler also calls
   `SetTotalEscrowForDenom`. Six equalities must hold between the last
   height before the upgrade and the upgrade height: native supply
   unchanged; `channel-48` escrow down by exactly the amount; the counter
   down by exactly the amount; every other channel's escrow unchanged; the
   recipient up by exactly the amount; replacement issuance equal to it.
   `checkRelease` is that test, and the reconciliation record now carries
   every channel's escrow so it can be run. Run it on a mainnet-state fork
   before any vote; we found no precedent of a chain doing this.
6. **Contract-held balances need a rule, not a hand.** Tokens inside a pool
   belong to whoever can take them out, and anyone can swap them out after
   the snapshot. A balance with no owner who can receive the replacement
   should not be released from escrow at all.

## Also riding channel-48: the marketplace

Thirteen of the 39 open sell orders on Regen's marketplace are priced in
USDC that arrived over this channel (three sellers; ten orders from one).
Regen proposal 86 removes that currency from the allowed list, which stops
new orders. It does not close these: `MsgBuyDirect` in regen-ledger v7.5.0
checks the bid denom against the order's market and never consults the
allowed list. After the route closes they stay fillable by anyone still
holding the bridged coin, and the seller is paid in a coin that can no
longer go home. `verify/stranded-sell-orders.mjs` lists them. The sellers
should be told, or the upgrade should cancel the orders.

## One option for items 3 and 6, already written and tested

Pay against surrendered tokens instead of a list: the holder sends axlREGEN
to a contract that can never send it back and receives the replacement 1:1.
No snapshot, no contract list, no second claim on another chain, and
whatever is never surrendered stays backed in escrow. The cost is that
holders must act. A tested implementation is
[`AxlRegenRedemption.sol`](https://github.com/Eco-Wealth/regen-arbitrum-migration/blob/main/contracts/regen/AxlRegenRedemption.sol)
(Apache-2.0 header in an MIT repository; it imports that repository's token
and would need a small adaptation, its own funding and a governance
registration). It is an alternative to the airdrop for a given balance, not
an addition: a holder who is on the list and can also surrender would be
paid twice unless the two have disjoint eligibility and disjoint funding.

## Reproduce

```sh
forge test                              # 10 pass, 1 fork test skipped without BASE_RPC_URL
node --test verify/accounting.test.mjs  # 24 pass
node verify/reconcile.mjs               # live read, writes a hashed record; exits 2 while backing is undetermined
node verify/stranded-sell-orders.mjs    # open sell orders priced in a currency bridged over channel-48
VERIFY_RPC_URL=... node verify/verify-snapshot.mjs
```
