// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Finite valueless-mock allocation for Base Sepolia testers.
/// Each address may claim the fixed amount exactly once. This makes NO claim
/// of one-human-per-wallet: anyone with a wallet and test ETH gas can claim
/// once per address, while inventory lasts. No minting, no admin withdrawal.
contract MockClaimDistributor {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    uint256 public immutable claimAmount;

    mapping(address => bool) public claimed;

    event Claimed(address indexed claimer, uint256 amount);

    error AlreadyClaimed(address claimer);
    error InventoryExhausted(uint256 remaining, uint256 required);
    error ZeroAddressOrAmount();

    constructor(IERC20 token_, uint256 claimAmount_) {
        if (address(token_) == address(0) || claimAmount_ == 0) revert ZeroAddressOrAmount();
        token = token_;
        claimAmount = claimAmount_;
    }

    function remaining() public view returns (uint256) {
        return token.balanceOf(address(this));
    }

    function claim() external {
        if (claimed[msg.sender]) revert AlreadyClaimed(msg.sender);
        uint256 bal = token.balanceOf(address(this));
        if (bal < claimAmount) revert InventoryExhausted(bal, claimAmount);
        claimed[msg.sender] = true; // consume before transfer
        token.safeTransfer(msg.sender, claimAmount);
        emit Claimed(msg.sender, claimAmount);
    }
}
