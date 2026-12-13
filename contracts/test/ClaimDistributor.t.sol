// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../src/MockERC20.sol";
import {MockClaimDistributor} from "../src/MockClaimDistributor.sol";

contract ClaimDistributorTest is Test {
    MockERC20 token; // MOCK-SPCXc, 8 decimals
    MockClaimDistributor distributor;

    address deployer = makeAddr("deployer");
    address tester1 = makeAddr("tester1");
    address tester2 = makeAddr("tester2");

    uint256 constant WHOLE = 1e8;
    uint256 constant CLAIM = 100 * WHOLE;
    uint256 constant ALLOCATION = 20 * CLAIM; // at least 20 testers

    function setUp() public {
        token = new MockERC20("MOCK SpaceX via Base (mock)", "MOCK-SPCXc", 8, ALLOCATION, deployer);
        distributor = new MockClaimDistributor(token, CLAIM);
        vm.prank(deployer);
        token.transfer(address(distributor), ALLOCATION);
    }

    function test_TwoSeparateOwnersCanClaim() public {
        vm.prank(tester1);
        distributor.claim();
        vm.prank(tester2);
        distributor.claim();
        assertEq(token.balanceOf(tester1), CLAIM);
        assertEq(token.balanceOf(tester2), CLAIM);
        assertEq(distributor.remaining(), ALLOCATION - 2 * CLAIM);
    }

    function test_DeployerIsNotTheOnlyParticipant() public {
        // The deployer funded the distributor but holds no allocation advantage:
        // they claim through the same once-per-address path as everyone else.
        assertEq(token.balanceOf(deployer), 0);
        vm.prank(deployer);
        distributor.claim();
        assertEq(token.balanceOf(deployer), CLAIM);
        vm.prank(tester1);
        distributor.claim();
        assertEq(token.balanceOf(tester1), CLAIM);
    }

    function test_DuplicateClaimRejected() public {
        vm.prank(tester1);
        distributor.claim();
        vm.prank(tester1);
        vm.expectRevert(abi.encodeWithSelector(MockClaimDistributor.AlreadyClaimed.selector, tester1));
        distributor.claim();
        assertEq(token.balanceOf(tester1), CLAIM, "balance unchanged on duplicate");
    }

    function test_ExhaustedInventoryRejected() public {
        // Fresh small allocation: 150 whole tokens, claims of 100 → second claim must fail.
        MockERC20 t3 = new MockERC20("MOCK SpaceX via Base (mock)", "MOCK-SPCXc", 8, 150 * WHOLE, address(this));
        MockClaimDistributor d3 = new MockClaimDistributor(t3, CLAIM);
        t3.transfer(address(d3), 150 * WHOLE);
        vm.prank(tester1);
        d3.claim();
        assertEq(t3.balanceOf(tester1), CLAIM);
        vm.prank(tester2);
        vm.expectRevert(abi.encodeWithSelector(MockClaimDistributor.InventoryExhausted.selector, 50 * WHOLE, CLAIM));
        d3.claim();
        assertEq(t3.balanceOf(tester2), 0);
    }
}
