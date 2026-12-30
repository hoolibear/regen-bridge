# regen-bridge

Rescue plan for axlREGEN holders on Base after Axelar voted to drop Regen (deadline: before January 14, 2027).

**Nothing is deployed. Contracts are unaudited drafts.**

| Path | What it is |
|---|---|
| `docs/governance-proposal.md` | Draft Regen proposal to release escrowed REGEN to Base holders |
| `src/AxlRegenMigrator.sol` | Option A: deposit axlREGEN, sent home to a Regen vault before the deadline |
| `src/RegenAirdrop.sol` | Option B: push replacement token to snapshot holders |
| `src/BridgedRegen.sol` | Replacement token (bREGEN, placeholder name) |
| `script/snapshot.mjs` | Read-only holder list and Merkle root |
| `verify/` | Read-only reconciliation of the Regen escrow against Axelar and every EVM chain that carries axlREGEN |
| `docs/review-findings.md` | Independent review: what the escrow owes today, defects with tests, preconditions for the upgrade |

## Run

```sh
npm install
git clone https://github.com/foundry-rs/forge-std lib/forge-std   # Foundry test library
BASE_RPC_URL=https://mainnet.base.org forge test                   # without the URL, fork tests are skipped
node script/snapshot.mjs                                           # writes snapshot/
node verify/reconcile.mjs                                          # what the escrow owes, across every chain
node --test verify/accounting.test.mjs
VERIFY_RPC_URL=<another operator> node verify/verify-snapshot.mjs  # every listed balance against chain state at the snapshot block
```

## How Base to Regen works today

`approve` the Axelar gateway, then `callContractWithToken("regen", <regen address>, 0x000000007b7d, "axlREGEN", amount)`.
`sendToken` no longer exists on the Base gateway. Seen on December 12, 2026: transfers by this call arrived on Regen in full.
Holders can also just use app.axelar.network and do not need our contract.

## Still to do

- [ ] Forum post, Regen team sign-off, ask Axelar about an exemption
- [ ] Vault multisig on Regen (migrator takes its address at deploy, cannot change)
- [ ] One small real deposit through the migrator before announcing. The fork test only shows Base accepts it, not that it arrives
- [ ] Deadline and minimum amount for the migrator
- [ ] New bridge (Hyperlane warp route; contract upload on Regen needs governance). **Not written.** Until it exists bREGEN cannot be redeemed
- [ ] Grant `MINTER_ROLE` only after the matching REGEN is locked
- [ ] Airdrop is prefunded by the bridge's one mint and holds no minting right; fund it with `airdropFunding` (the wallet total) from the snapshot summary and nothing more, since it cannot return a surplus; contract holders handled separately, out of the rest of `escrowBacked`
- [ ] Run `verify/verify-snapshot.mjs` on the final snapshot from a second RPC operator before the root is used
- [ ] Audit
