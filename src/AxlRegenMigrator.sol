// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IAxelarGateway {
    function tokenAddresses(string calldata symbol) external view returns (address);
    function callContractWithToken(
        string calldata chain,
        string calldata to,
        bytes calldata payload,
        string calldata symbol,
        uint256 amount
    ) external;
}

/// @notice Option A. Takes axlREGEN and, in the same transaction, sends it home through
/// Axelar to a fixed vault on Regen. No owner, no withdraw, nothing changeable.
contract AxlRegenMigrator {
    using SafeERC20 for IERC20;

    string private constant SYMBOL = "axlREGEN";
    /// @dev Version 0 followed by "{}": a plain token transfer to a Cosmos address. Same bytes
    /// as successful Base to Regen transfers observed in December 2026.
    bytes private constant PAYLOAD = hex"000000007b7d";

    IAxelarGateway public immutable gateway;
    IERC20 public immutable axlRegen;
    uint256 public immutable deadline;
    /// @notice Keeps dust out of the records.
    uint256 public immutable minAmount;
    string public vault;

    /// @dev Check each deposit arrived at the vault before counting it.
    event Deposited(address indexed account, uint256 amount);

    error Closed();
    error TooSmall();
    error BadConfig();

    constructor(IAxelarGateway gateway_, string memory vault_, uint256 deadline_, uint256 minAmount_) {
        address token = gateway_.tokenAddresses(SYMBOL);
        if (token == address(0) || bytes(vault_).length == 0 || deadline_ <= block.timestamp || minAmount_ == 0) {
            revert BadConfig();
        }
        gateway = gateway_;
        axlRegen = IERC20(token);
        vault = vault_;
        deadline = deadline_;
        minAmount = minAmount_;
    }

    function deposit(uint256 amount) external {
        if (block.timestamp >= deadline) revert Closed();
        if (amount < minAmount) revert TooSmall();
        emit Deposited(msg.sender, amount);
        axlRegen.safeTransferFrom(msg.sender, address(this), amount);
        axlRegen.forceApprove(address(gateway), amount);
        gateway.callContractWithToken("regen", vault, PAYLOAD, SYMBOL, amount);
    }
}
