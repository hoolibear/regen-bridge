// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BridgedRegen} from "../src/BridgedRegen.sol";
import {RegenAirdrop} from "../src/RegenAirdrop.sol";

/// Regressions for the review in docs/review-findings.md. F1, F2 and F4 were
/// reproduced against the first draft (commit dfc8649) and are closed by the
/// prefunded airdrop; the tests below hold the closed behaviour. F3 is a
/// property of the token and is still open: its test documents it.
contract FindingsTest is Test {
    BridgedRegen token;
    address bridge = address(0xB21D6E);
    address a = address(0xA11CE);
    address b = address(0xB0B);
    uint256 constant A_AMT = 10e6;
    uint256 constant B_AMT = 20e6;
    uint256 constant SNAPSHOT_TOTAL = A_AMT + B_AMT;

    function setUp() public {
        token = new BridgedRegen(address(this));
        token.grantRole(token.MINTER_ROLE(), bridge);
    }

    function leaf(address who, uint256 amt) internal view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, who, amt))));
    }

    function root() internal view returns (bytes32) {
        (bytes32 x, bytes32 y) = (leaf(a, A_AMT), leaf(b, B_AMT));
        return x < y ? keccak256(abi.encode(x, y)) : keccak256(abi.encode(y, x));
    }

    function proofFor(address other, uint256 amt) internal view returns (bytes32[] memory p) {
        p = new bytes32[](1);
        p[0] = leaf(other, amt);
    }

    function funded() internal returns (RegenAirdrop d) {
        d = new RegenAirdrop(IERC20(address(token)), root(), SNAPSHOT_TOTAL);
        // The bridge's one mint, against the REGEN it locked.
        vm.prank(bridge);
        token.mint(address(d), SNAPSHOT_TOTAL);
    }

    /// F1. Claims hand out the prefunded balance and never change supply.
    /// (First draft: the airdrop minted again, so the agreed flow ended at
    /// twice the backing with the prefunded half stranded.)
    function test_F1_claimsNeverChangeSupply() public {
        RegenAirdrop d = funded();
        assertFalse(token.hasRole(token.MINTER_ROLE(), address(d)), "the airdrop holds no minting right");
        d.claim(a, A_AMT, proofFor(b, B_AMT));
        d.claim(b, B_AMT, proofFor(a, A_AMT));
        assertEq(token.totalSupply(), SNAPSHOT_TOTAL);
        assertEq(token.balanceOf(address(d)), 0);
        assertEq(token.balanceOf(a) + token.balanceOf(b), SNAPSHOT_TOTAL);
    }

    /// Replay protection is permanent state, not a record that expires: a
    /// claim already paid is refused ten years on, whoever sends it.
    function test_replayIsRefusedForever() public {
        RegenAirdrop d = funded();
        d.claim(a, A_AMT, proofFor(b, B_AMT));
        vm.warp(block.timestamp + 3650 days);
        vm.roll(block.number + 100_000_000);
        vm.prank(b);
        vm.expectRevert();
        d.claim(a, A_AMT, proofFor(b, B_AMT));
        assertEq(token.balanceOf(a), A_AMT);
        assertEq(token.totalSupply(), SNAPSHOT_TOTAL);
    }

    /// F2. A second airdrop over the same root pays nothing unless someone
    /// funds it. (First draft: it minted the snapshot a second time.)
    function test_F2_secondAirdropOverSameRootPaysNothing() public {
        funded();
        RegenAirdrop d2 = new RegenAirdrop(IERC20(address(token)), root(), SNAPSHOT_TOTAL);
        bytes32[] memory p = proofFor(b, B_AMT);
        vm.expectRevert();
        d2.claim(a, A_AMT, p);
        assertEq(token.totalSupply(), SNAPSHOT_TOTAL);
    }

    /// F4. A proof built for one chain fails on another, even with a funded
    /// airdrop on the same root. (First draft: the leaf was (account, amount)
    /// only and the same proof paid on every chain.)
    function test_F4_proofFromAnotherChainFails() public {
        RegenAirdrop d = funded();
        bytes32[] memory p = proofFor(b, B_AMT);
        vm.chainId(42220);
        vm.expectRevert(RegenAirdrop.BadProof.selector);
        d.claim(a, A_AMT, p);
    }

    /// A batch pays every row once and a repeated row is skipped, not paid twice.
    function test_batchPaysEachRowOnce() public {
        RegenAirdrop d = funded();
        address[] memory who = new address[](3);
        uint256[] memory amt = new uint256[](3);
        bytes32[][] memory proofs = new bytes32[][](3);
        (who[0], amt[0], proofs[0]) = (a, A_AMT, proofFor(b, B_AMT));
        (who[1], amt[1], proofs[1]) = (b, B_AMT, proofFor(a, A_AMT));
        (who[2], amt[2], proofs[2]) = (a, A_AMT, proofFor(b, B_AMT));
        d.claimBatch(who, amt, proofs);
        assertEq(token.balanceOf(a), A_AMT);
        assertEq(d.distributed(), SNAPSHOT_TOTAL);
    }

    /// F3, OPEN. The token's admin can name any minter at any time and a
    /// minter has no ceiling: conservation of supply rests on one key. This
    /// test passes today; it should be made to fail by fixing the minter set
    /// once the bridge is known (see docs/review-findings.md).
    function test_F3_open_adminCanMintWithoutBacking() public {
        address anyone = address(0xBEEF);
        token.grantRole(token.MINTER_ROLE(), anyone);
        vm.prank(anyone);
        token.mint(anyone, 1_000_000_000e6);
        assertEq(token.totalSupply(), 1_000_000_000e6);
    }
}
