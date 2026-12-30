// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @notice Option B. Anyone may submit a claim, but tokens only go to the listed account,
/// so an operator can push to every holder and holders do nothing.
///
/// The airdrop is PREFUNDED and holds no minting right: the bridge mints the rescued
/// amount once, to this contract, against the REGEN it locked, and this contract can only
/// hand out what it was given. Total supply never moves on a claim.
contract RegenAirdrop {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    bytes32 public immutable root;
    /// @notice Must equal the native REGEN set aside for this airdrop.
    uint256 public immutable cap;
    uint256 public distributed;
    mapping(address => bool) public claimed;

    error AlreadyClaimed();
    error BadProof();
    error OverCap();

    constructor(IERC20 token_, bytes32 root_, uint256 cap_) {
        token = token_;
        root = root_;
        cap = cap_;
    }

    function claim(address account, uint256 amount, bytes32[] calldata proof) public {
        if (claimed[account]) revert AlreadyClaimed();
        // The chain id is inside the leaf, so a list built for one chain proves nothing on another.
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(block.chainid, account, amount))));
        if (!MerkleProof.verifyCalldata(proof, root, leaf)) revert BadProof();
        if (distributed + amount > cap) revert OverCap();
        claimed[account] = true;
        distributed += amount;
        token.safeTransfer(account, amount);
    }

    /// @notice Skips already claimed accounts so one claim cannot block a batch.
    function claimBatch(address[] calldata accounts, uint256[] calldata amounts, bytes32[][] calldata proofs) external {
        require(accounts.length == amounts.length && accounts.length == proofs.length, "length");
        for (uint256 i; i < accounts.length; ++i) {
            if (!claimed[accounts[i]]) claim(accounts[i], amounts[i], proofs[i]);
        }
    }
}
