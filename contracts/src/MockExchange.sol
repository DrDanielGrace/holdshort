// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IHoldShortExchange {
    function quote(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256 amountOut);
    function swapExactIn(address tokenIn, address tokenOut, uint256 amountIn, address recipient)
        external
        returns (uint256 amountOut);
}

/// @notice Simple exact-input mock exchange with transparent scenario pricing.
/// Mock pair only: MOCK-SPCXc (8 decimals) -> MOCK-USDC (6 decimals).
/// Scenario price: 250 MOCK-USDC per whole MOCK-SPCXc unless changed at deploy.
/// amountOut = amountIn * priceUsdcPerWhole * 1e6 / 1e8 (integer truncation).
contract MockExchange is IHoldShortExchange {
    using SafeERC20 for IERC20;

    address public immutable tokenIn;
    address public immutable tokenOut;
    uint256 public immutable priceOutPerWholeIn; // in tokenOut raw units per 1e8 tokenIn raw units

    event Swapped(address indexed sender, address indexed recipient, uint256 amountIn, uint256 amountOut);

    error WrongPair();
    error ZeroAmount();

    constructor(address tokenIn_, address tokenOut_, uint256 priceOutPerWholeIn_) {
        tokenIn = tokenIn_;
        tokenOut = tokenOut_;
        priceOutPerWholeIn = priceOutPerWholeIn_;
    }

    function quote(address tokenIn_, address tokenOut_, uint256 amountIn) public view returns (uint256) {
        if (tokenIn_ != tokenIn || tokenOut_ != tokenOut) revert WrongPair();
        return (amountIn * priceOutPerWholeIn) / 1e8;
    }

    function swapExactIn(address tokenIn_, address tokenOut_, uint256 amountIn, address recipient)
        external
        returns (uint256 amountOut)
    {
        if (amountIn == 0) revert ZeroAmount();
        amountOut = quote(tokenIn_, tokenOut_, amountIn);
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenOut).safeTransfer(recipient, amountOut);
        emit Swapped(msg.sender, recipient, amountIn, amountOut);
    }
}
