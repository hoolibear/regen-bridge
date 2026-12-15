# Draft: Protect Base REGEN holders when Axelar drops Regen

*Status: draft for discussion on the Regen forum. Not submitted.*

## Summary

Axelar governance passed [Proposal 514](https://www.axelar.network/blog/discontinuing-23-chain-integrations), which approves ending 23 chain integrations, including Regen. Holders are asked to move assets before **January 14, 2027**.

Holders of axlREGEN on Base who miss this are likely to be left with a token that cannot be redeemed, while the REGEN backing it stays locked on Regen Ledger. This proposal asks the community to release that backing to them.

## Facts (checked December 15, 2026)

| Item | Value |
|---|---|
| axlREGEN on Base | `0x2e6c05f1f7d1f4eb9a088bf12257f1647682b754`, 6 decimals |
| Supply on Base | about 21.93M |
| Regen transfer channel to Axelar | `channel-48` (Axelar side `channel-29`) |
| Escrow account | `regen19xpt04xkxxnlnxcze9cje78c2jsa2vkyfy6v6p` |
| Escrow balance | about 25.83M REGEN |

The escrow backs axlREGEN on every chain, not only Base. Only the Base share may move.

Proposal 514 is a signaling vote and executes nothing. Axelar needs further proposals to shut the route down.

## What we ask

**This signaling proposal** asks the community to agree in principle that:

1. Base holders who did not exit will be made whole 1:1 with a replacement token on Base.
2. A later software upgrade will move exactly the unredeemed Base supply from escrow into the lock account of a new bridge.
3. Holders do nothing. The replacement is sent to the same Base address.

**The later upgrade proposal** must not run until all of these are true:

- The Axelar route to Regen is confirmed disabled, or the upgrade itself closes `channel-48`. Otherwise the same REGEN could be redeemed twice.
- A snapshot block is published, taken after the route is disabled, with its Merkle root and the script that built it.
- The amount moved equals the snapshot total, including a reviewed list of contract holders.
- The IBC module's tracked escrow total for `uregen` is reduced by the same amount.
- The new bridge has been audited and its lock account is named.
- Pending transfers on `channel-48` have been settled or accounted for.

## Snapshot rules

- Wallets receive their axlREGEN balance at the snapshot block.
- Contract holders, such as the Aerodrome pool, are listed separately and resolved by hand so liquidity providers are not skipped.
- After the snapshot, axlREGEN carries no claim. This must be announced widely beforehand.

## Open questions

- Will Axelar delay or exempt Regen if asked? That would be the cheapest fix.
- Who runs the new bridge validators, and who holds the admin multisig?
- What happens to the rest of the escrow, which backs axlREGEN on other chains?
- Who pays for the audit? At $0.000782 per REGEN the Base supply is worth about $17k.
- Exact Axelar shutdown date for this route.

## Risks

- A wrong amount or an open route could leave REGEN under-backed or claimed twice.
- Moving escrow by upgrade is an exceptional act. It should be limited to this channel and amount.
- The new token is not the old one. Listings and liquidity have to move.
