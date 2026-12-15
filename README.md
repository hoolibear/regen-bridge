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

## Run

```sh
npm install
git clone https://github.com/foundry-rs/forge-std lib/forge-std   # Foundry test library
BASE_RPC_URL=https://mainnet.base.org forge test                   # without the URL, fork tests are skipped
node script/snapshot.mjs                                           # writes snapshot/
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
- [ ] Airdrop `cap` = snapshot total; contract holders handled separately
- [ ] Audit
