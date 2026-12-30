// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BridgedRegen} from "../src/BridgedRegen.sol";
import {RegenAirdrop} from "../src/RegenAirdrop.sol";
import {AxlRegenMigrator, IAxelarGateway} from "../src/AxlRegenMigrator.sol";

contract AirdropTest is Test {
    BridgedRegen token;
    address a = address(0xA11CE);
    address b = address(0xB0B);

    function setUp() public {
        token = new BridgedRegen(address(this));
    }

    function leaf(address who, uint256 amt) internal view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, who, amt))));
    }

    function pair(bytes32 x, bytes32 y) internal pure returns (bytes32) {
        return x < y ? keccak256(abi.encode(x, y)) : keccak256(abi.encode(y, x));
    }

    function proofOf(bytes32 s) internal pure returns (bytes32[] memory p) {
        p = new bytes32[](1);
        p[0] = s;
    }

    /// The airdrop is prefunded with the snapshot total (30) and holds no minting right.
    function make(uint256 cap) internal returns (RegenAirdrop d) {
        d = new RegenAirdrop(IERC20(address(token)), pair(leaf(a, 10), leaf(b, 20)), cap);
        token.grantRole(token.MINTER_ROLE(), address(this));
        token.mint(address(d), 30);
        token.revokeRole(token.MINTER_ROLE(), address(this));
    }

    function test_claimPaysListedAccountOnce() public {
        RegenAirdrop d = make(30);
        vm.prank(address(0xBAD));
        d.claim(a, 10, proofOf(leaf(b, 20)));
        assertEq(token.balanceOf(a), 10);
        vm.expectRevert(RegenAirdrop.AlreadyClaimed.selector);
        d.claim(a, 10, proofOf(leaf(b, 20)));
    }

    function test_wrongAmountRejected() public {
        RegenAirdrop d = make(30);
        vm.expectRevert(RegenAirdrop.BadProof.selector);
        d.claim(a, 11, proofOf(leaf(b, 20)));
    }

    function test_capHolds() public {
        RegenAirdrop d = make(15);
        d.claim(a, 10, proofOf(leaf(b, 20)));
        vm.expectRevert(RegenAirdrop.OverCap.selector);
        d.claim(b, 20, proofOf(leaf(a, 10)));
    }

    function test_onlyMinterMints() public {
        vm.prank(a);
        vm.expectRevert();
        token.mint(a, 1);
    }
}

/// Runs against the real Axelar gateway. Needs BASE_RPC_URL, otherwise skipped.
contract MigratorForkTest is Test {
    address constant GATEWAY = 0xe432150cce91c13a887f7D836923d5597adD8E31;
    AxlRegenMigrator m;
    IERC20 axl;
    address user = address(0xA11CE);

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        vm.skip(bytes(rpc).length == 0);
        vm.createSelectFork(rpc);
        // Placeholder vault, for simulation only.
        m = new AxlRegenMigrator(IAxelarGateway(GATEWAY), "regen1placeholder", block.timestamp + 1 days, 1000e6);
        axl = m.axlRegen();
        deal(address(axl), user, 5000e6);
    }

    function test_depositSendsThroughGateway() public {
        uint256 supply = axl.totalSupply();
        vm.startPrank(user);
        axl.approve(address(m), 5000e6);
        m.deposit(5000e6);
        assertEq(axl.balanceOf(user), 0);
        assertEq(axl.balanceOf(address(m)), 0);
        assertEq(axl.totalSupply(), supply - 5000e6);
    }

    function test_closedAfterDeadline() public {
        vm.warp(m.deadline());
        vm.expectRevert(AxlRegenMigrator.Closed.selector);
        m.deposit(5000e6);
    }

    function test_tooSmallRejected() public {
        vm.expectRevert(AxlRegenMigrator.TooSmall.selector);
        m.deposit(1);
    }
}
