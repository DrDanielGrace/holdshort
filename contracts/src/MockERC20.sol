// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Valueless mock token for local / Base Sepolia demonstrations only.
/// Names must clearly say MOCK. No real USDC, no transferable financial claim.
contract MockERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply, address initialHolder)
        ERC20(name_, symbol_)
    {
        _decimals = decimals_;
        if (initialHolder != address(0) && initialSupply > 0) {
            _mint(initialHolder, initialSupply);
        }
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }
}
