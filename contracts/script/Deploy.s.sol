// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "../src/MockERC20.sol";
import {MockExchange} from "../src/MockExchange.sol";
import {MockClaimDistributor} from "../src/MockClaimDistributor.sol";
import {HoldShortPolicy} from "../src/HoldShortPolicy.sol";

/// @notice Deployment guardrails: local chain or Base Sepolia (84532) only,
/// valueless mocks only. Refuses mainnet (8453) and requires an explicit
/// verifier address. Run only with Daniel's separate authorisation for Sepolia.
/// B1: finite test allocation — 20 testers × 100 MOCK-SPCXc via the claim
/// distributor (once per address). The deployer ends with ZERO MOCK-SPCXc;
/// participation is open to any wallet with test-ETH gas, not deployer-only.
contract Deploy is Script {
    uint256 constant CLAIM_AMOUNT = 100 * 1e8; // 100 whole MOCK-SPCXc (8 decimals)
    uint256 constant CLAIM_ALLOCATION = 20 * CLAIM_AMOUNT; // 2,000 whole tokens

    function run() external {
        require(block.chainid == 31337 || block.chainid == 84532, "wrong chain: local or Base Sepolia only");
        address verifier = vm.envAddress("SIMULATION_VERIFIER_ADDRESS");
        require(verifier != address(0), "verifier required");

        vm.startBroadcast();
        MockERC20 spcx = new MockERC20("MOCK SpaceX via Base (mock)", "MOCK-SPCXc", 8, CLAIM_ALLOCATION, msg.sender);
        MockERC20 usdc = new MockERC20("MOCK USD Coin (mock)", "MOCK-USDC", 6, 1_000_000e6, msg.sender);
        MockExchange exchange = new MockExchange(address(spcx), address(usdc), 250e6);
        MockClaimDistributor claims = new MockClaimDistributor(spcx, CLAIM_AMOUNT);
        spcx.transfer(address(claims), CLAIM_ALLOCATION);
        usdc.transfer(address(exchange), 1_000_000e6);
        HoldShortPolicy policy = new HoldShortPolicy(verifier);
        vm.stopBroadcast();

        console2.log("MOCK-SPCXc", address(spcx));
        console2.log("MOCK-USDC", address(usdc));
        console2.log("MockExchange", address(exchange));
        console2.log("MockClaimDistributor", address(claims));
        console2.log("HoldShortPolicy", address(policy));
        console2.log("claimAmount (raw)", CLAIM_AMOUNT);
        console2.log("deployer MOCK-SPCXc balance after funding (raw)", spcx.balanceOf(msg.sender));
    }
}
