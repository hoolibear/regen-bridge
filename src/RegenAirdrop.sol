// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {BridgedRegen} from "./BridgedRegen.sol";

/// @notice Option B. Anyone may submit a claim, but tokens only go to the listed account,
/// so an operator can push to every holder and holders do nothing.
contract RegenAirdrop {
    BridgedRegen public immutable token;
    bytes32 public immutable root;
    /// @notice Must equal the native REGEN set aside for this airdrop.
    uint256 public immutable cap;
    uint256 public distributed;
    mapping(address => bool) public claimed;

    error AlreadyClaimed();
    error BadProof();
    error OverCap();

    constructor(BridgedRegen token_, bytes32 root_, uint256 cap_) {
        token = token_;
        root = root_;
        cap = cap_;
    }

    function claim(address account, uint256 amount, bytes32[] calldata proof) public {
        if (claimed[account]) revert AlreadyClaimed();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(account, amount))));
        if (!MerkleProof.verifyCalldata(proof, root, leaf)) revert BadProof();
        if (distributed + amount > cap) revert OverCap();
        claimed[account] = true;
        distributed += amount;
        token.mint(account, amount);
    }

    /// @notice Skips already claimed accounts so one claim cannot block a batch.
    function claimBatch(address[] calldata accounts, uint256[] calldata amounts, bytes32[][] calldata proofs) external {
        require(accounts.length == amounts.length && accounts.length == proofs.length, "length");
        for (uint256 i; i < accounts.length; ++i) {
            if (!claimed[accounts[i]]) claim(accounts[i], amounts[i], proofs[i]);
        }
    }
}
