# axlREGEN exit reconciliation

One read-only script that answers one question before anyone moves escrowed
REGEN: **what exactly does the channel-48 escrow on Regen Ledger still owe,
and to whom?**

It holds no key and sends no transaction. Node 20 or newer, no dependencies.

```sh
node reconcile.mjs                    # read now, print the table, write a JSON record
node reconcile.mjs --out records      # where the record goes
node --test accounting.test.mjs       # the arithmetic, no network
node stranded-sell-orders.mjs         # open Regen sell orders priced in a currency bridged over channel-48
```

## What it reads

| Layer | Source | Pinned by |
|---|---|---|
| Regen escrow for `channel-48` | bank balance of the ICS-20 escrow account, derived from the channel id and required to equal the node's own `escrow_address` answer | height and block hash, same answer from 2+ LCDs |
| Axelar voucher supply and every holder | `ibc/5336218F...E948` on axelar-dojo-1 | height and block hash, same answer from 2+ LCDs |
| Which chains carry axlREGEN | Axelar's own registry (`chains_by_asset/uregen`), not a list in this file | same Axelar height |
| axlREGEN `totalSupply` per EVM chain | the token named by Axelar's registry and by the chain's own gateway (both must agree) | the finalized block and its hash where a public node serves that state, else twelve blocks behind the head, flagged; every RPC that answers must agree |
| In-flight packets | packet commitments on both ends of the channel | same heights |

A chain Axelar registers that this file has no RPC for stops the run. Regen
or Axelar sources that disagree stop the run. EVM sources that disagree leave
that chain unread. Backing is `BACKED` only when every chain has two agreeing
reads at a finalized block; a keyed archive RPC per chain (`--endpoints`) is
what makes that reachable.

## The three identities

1. **Regen escrow backs Axelar voucher supply.** Escrow minus supply is a
   residual that only a pending packet can explain.
2. **Axelar holders sum to voucher supply.** Exact, inside one block.
3. **Axelar's lock account backs the sum of axlREGEN on every EVM chain.**
   Axelar locks the voucher into one account (sha256 of the voucher denom,
   `GetEscrowAddress` in axelar-core) whenever REGEN is routed onward, and
   unlocks it on the way back. Lock account minus the supply read is on a
   chain that could not be read, or a transfer that locked and never became
   a token, or a token that burned and never unlocked.

The four output lines (EVM circulating, Axelar lock account on no chain
read, Axelar accounts, Regen escrow with no voucher) partition the escrow
exactly, so nothing is counted twice.

Backing is reported as `BACKED`, `SHORTFALL` or `UNDETERMINED`. One unread
chain makes it `UNDETERMINED`; it is never rounded up to `BACKED`.

## Three checks for the rescue itself

`accounting.mjs` also carries three pure checks, each with tests.

- **`checkSnapshot`**: a holder list against chain state, holder by holder.
  A list rebuilt from Transfer logs can sum to `totalSupply` and still be
  wrong: a missed transfer from A to B moves nothing in the sum. Every listed
  amount must equal `balanceOf` at the snapshot block, and the confirmed
  balances must reach `totalSupply`, which proves no holder is missing.
  `verify-snapshot.mjs`, which ships beside the snapshot script in the
  rescue repository, runs it against a snapshot directory.
- **`checkSnapshotSet`**: per-chain snapshots against ONE reconciliation
  record. axlREGEN can cross between EVM chains through Axelar without
  touching Regen, so snapshots taken at unrelated moments can each be right
  and together pay one token twice. The set passes only when the record is
  final and backed, every chain with supply has exactly one snapshot, and
  each snapshot is of the very block the record read.
- **`checkRelease`**: two readings around a Regen Ledger upgrade that moves
  REGEN out of the channel-48 escrow. Native supply unchanged, the channel's
  escrow down by exactly the amount, the transfer module's `total_escrow`
  counter down by exactly the amount, every other channel's escrow
  untouched, the recipient up by exactly the amount, replacement issuance
  equal to it. The record carries every channel's escrow for this reason.

## What it does not prove

- **It is not a snapshot.** While Regen is activated on Axelar and channel-48
  is open, balances move. Every record says `final: false`. A final record is
  only possible after the route is confirmed closed on chain.
- **A residual is not a surplus.** REGEN in Axelar's lock account that
  matches no token on a chain the run could read is an unresolved obligation
  until someone shows where the claim went. A mint that Axelar approved and
  nobody executed on the destination chain can still be executed.
- **Heights are per chain, not simultaneous.** Nineteen chains cannot be read
  at one instant. The record carries each chain's block so a later reader can
  re-read the same blocks from an archive node.
- **It does not list holders.** Holder lists per chain are the snapshot
  script's job; this bounds the total that any set of holder lists may claim.

## Record

`reconciliation-regen-<height>.json`: every input, every source URL, every
block hash, the result, and the sha256 printed at the end of the run.
