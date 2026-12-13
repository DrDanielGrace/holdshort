// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../src/MockERC20.sol";
import {HoldShortPractice} from "../src/HoldShortPractice.sol";

contract HoldShortPracticeTest is Test {
    uint256 constant REQUIRED_CHAIN = 84532;
    address constant OFFICIAL = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    uint256 constant WHOLE = 1e8;
    uint256 constant CENT = 1e6; // one whole unit at 100 test USDC in controlled terms

    MockERC20 usdc;
    HoldShortPractice practice;
    bytes32 assetId;

    uint256 attestorKey = 0xA77E5701A5701A5701A5701A5701A5701A5701A5701A5701A5701A5701A5701;
    address attestor;
    address buyer = makeAddr("buyer");
    address buyer2 = makeAddr("buyer2");
    address stranger = makeAddr("stranger");

    function setUp() public {
        vm.chainId(REQUIRED_CHAIN);
        deployCodeTo("MockERC20.sol", abi.encode("Circle USDC test fixture", "USDC", 6, 1_000_000e6, address(this)), OFFICIAL);
        usdc = MockERC20(OFFICIAL);
        attestor = vm.addr(attestorKey);
        practice = new HoldShortPractice(attestor, WHOLE);
        assetId = practice.spcxcAssetId();
        usdc.transfer(buyer, 20e6);
        usdc.transfer(buyer2, 20e6);
        usdc.transfer(address(practice), 2e6); // reserve for positive settlement differences
    }

    function _quote(address wallet, uint8 side, uint256 units, uint256 amount, uint256 nonce, uint256 generation) internal view returns (HoldShortPractice.Quote memory q) {
        q = HoldShortPractice.Quote({
            orderId: keccak256(abi.encode(wallet, side, units, amount, nonce, generation)),
            wallet: wallet,
            assetId: assetId,
            side: side,
            assetUnits: units,
            usdcAmount: amount,
            referenceChainId: 8453,
            referenceBlockNumber: 123456,
            referenceBlockHash: bytes32(uint256(0xabc)),
            quoteNonce: nonce,
            positionGeneration: generation,
            issuedAt: uint64(block.timestamp),
            expiresAt: uint64(block.timestamp + 60)
        });
    }

    function _sign(HoldShortPractice.Quote memory q, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, practice.quoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    function _approveAndBuy(address wallet, uint256 units, uint256 amount, uint256 nonce) internal returns (HoldShortPractice.Quote memory q) {
        q = _quote(wallet, 1, units, amount, nonce, practice.positionGenerations(wallet, assetId));
        bytes memory sig = _sign(q, attestorKey);
        vm.prank(wallet);
        usdc.approve(address(practice), amount);
        vm.prank(wallet);
        practice.buy(q, sig);
    }

    function test_BuySellRoundTripUsesExactPrincipalAndReserveOnce() public {
        uint256 units = WHOLE / 100;
        HoldShortPractice.Quote memory buyQ = _approveAndBuy(buyer, units, 101e4, 1); // 1.01 test USDC
        assertEq(usdc.balanceOf(address(practice)), 2e6 + 101e4);
        (uint256 qty, uint256 principal, uint256 generation) = practice.positions(buyer, assetId);
        assertEq(qty, units);
        assertEq(principal, 101e4);
        assertEq(generation, 0);

        bytes memory replaySig = _sign(buyQ, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.QuoteNonceUsed.selector);
        practice.buy(buyQ, replaySig);

        HoldShortPractice.Quote memory sellQ = _quote(buyer, 2, units, 105e4, 2, 0); // 1.05 payout
        bytes memory sellSig = _sign(sellQ, attestorKey);
        vm.prank(buyer);
        practice.sell(sellQ, sellSig);
        assertEq(usdc.balanceOf(buyer), 20e6 - 101e4 + 105e4);
        assertEq(usdc.balanceOf(address(practice)), 2e6 - 4e4);
        assertEq(practice.totalOpenPrincipal(), 0);
        assertEq(practice.positionGenerations(buyer, assetId), 1);
    }

    function test_PositionGenerationInvalidatesOldAuthorisationAfterReopen() public {
        uint256 units = WHOLE / 100;
        _approveAndBuy(buyer, units, 100e4, 1);
        HoldShortPractice.Quote memory closeQ = _quote(buyer, 2, units, 100e4, 2, 0);
        bytes memory closeSig = _sign(closeQ, attestorKey);
        vm.prank(buyer);
        practice.sell(closeQ, closeSig);

        HoldShortPractice.Quote memory staleOpen = _quote(buyer, 1, units, 100e4, 3, 0);
        vm.prank(buyer);
        usdc.approve(address(practice), 100e4);
        bytes memory staleSig = _sign(staleOpen, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.StalePositionGeneration.selector);
        practice.buy(staleOpen, staleSig);

        HoldShortPractice.Quote memory freshOpen = _quote(buyer, 1, units, 100e4, 4, 1);
        bytes memory freshSig = _sign(freshOpen, attestorKey);
        vm.prank(buyer);
        practice.buy(freshOpen, freshSig);
        (uint256 qty,, uint256 generation) = practice.positions(buyer, assetId);
        assertEq(qty, units);
        assertEq(generation, 1);
    }

    function test_OrderIdCannotBeReusedEvenWithNewNonce() public {
        uint256 units = WHOLE / 100;
        HoldShortPractice.Quote memory first = _quote(buyer, 1, units, 100e4, 10, 0);
        first.orderId = bytes32(uint256(0xBEEF));
        bytes memory sig1 = _sign(first, attestorKey);
        vm.prank(buyer);
        usdc.approve(address(practice), 100e4);
        vm.prank(buyer);
        practice.buy(first, sig1);

        HoldShortPractice.Quote memory closeQ = _quote(buyer, 2, units, 100e4, 11, 0);
        bytes memory closeSig = _sign(closeQ, attestorKey);
        vm.prank(buyer);
        practice.sell(closeQ, closeSig);

        HoldShortPractice.Quote memory reusedOrder = _quote(buyer, 1, units, 100e4, 12, 1);
        reusedOrder.orderId = bytes32(uint256(0xBEEF));
        vm.prank(buyer);
        usdc.approve(address(practice), 100e4);
        bytes memory reusedSig = _sign(reusedOrder, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.OrderAlreadyUsed.selector);
        practice.buy(reusedOrder, reusedSig);
    }

    function test_RejectsWrongSignerSenderSideAmountExpiryAndPartialClose() public {
        uint256 units = WHOLE / 100;
        HoldShortPractice.Quote memory q = _quote(buyer, 1, units, 100e4, 1, 0);

        vm.prank(buyer);
        usdc.approve(address(practice), 100e4);
        bytes memory badSig = _sign(q, 0x1234);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.InvalidQuoteSignature.selector);
        practice.buy(q, badSig);

        bytes memory goodSig = _sign(q, attestorKey);
        vm.prank(stranger);
        vm.expectRevert(HoldShortPractice.QuoteWalletMismatch.selector);
        practice.buy(q, goodSig);

        HoldShortPractice.Quote memory wrongSide = _quote(buyer, 1, units, 100e4, 1, 0);
        wrongSide.side = 2;
        bytes memory wrongSideSig = _sign(wrongSide, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.UnsupportedSide.selector);
        practice.buy(wrongSide, wrongSideSig);

        HoldShortPractice.Quote memory expired = _quote(buyer, 1, units, 100e4, 1, 0);
        expired.expiresAt = uint64(block.timestamp);
        bytes memory expiredSig = _sign(expired, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.QuoteExpired.selector);
        practice.buy(expired, expiredSig);

        vm.prank(buyer);
        practice.buy(q, goodSig);
        HoldShortPractice.Quote memory partialClose = _quote(buyer, 2, units / 2, 50e4, 2, 0);
        bytes memory partialSig = _sign(partialClose, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.PositionSizeMismatch.selector);
        practice.sell(partialClose, partialSig);
    }

    function test_InsufficientBalanceAndAllowanceRevertWithoutMutation() public {
        uint256 units = WHOLE / 100;
        HoldShortPractice.Quote memory q = _quote(buyer, 1, units, 100e4, 1, 0);
        bytes memory sig = _sign(q, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.InsufficientAllowance.selector);
        practice.buy(q, sig);

        vm.prank(buyer);
        usdc.transfer(stranger, 20e6);
        vm.prank(buyer);
        usdc.approve(address(practice), 100e4);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.InsufficientBalance.selector);
        practice.buy(q, sig);
        assertEq(practice.totalOpenPrincipal(), 0);
    }

    function test_ReserveProtectsOtherUsersPrincipalAndPayoutShortfallReverts() public {
        uint256 units = WHOLE / 100;
        // Deploy a fresh contract with no reserve, then user1 and user2 each deposit 1.00.
        practice = new HoldShortPractice(attestor, WHOLE);
        assetId = practice.spcxcAssetId();
        _approveAndBuy(buyer, units, 100e4, 1);
        _approveAndBuy(buyer2, units, 100e4, 1);
        assertEq(usdc.balanceOf(address(practice)), 200e4);

        HoldShortPractice.Quote memory gainSell = _quote(buyer, 2, units, 110e4, 2, 0);
        bytes memory gainSig = _sign(gainSell, attestorKey);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(HoldShortPractice.ReserveShortfall.selector, 90e4, 100e4));
        practice.sell(gainSell, gainSig);
        (uint256 qty,,) = practice.positions(buyer, assetId);
        assertEq(qty, units, "failed payout does not clear position");

        usdc.transfer(address(practice), 20e4); // explicit reserve top-up, not another user's principal
        vm.prank(buyer);
        practice.sell(gainSell, gainSig);
        assertEq(practice.totalOpenPrincipal(), 100e4);
        assertEq(usdc.balanceOf(address(practice)), 110e4);
    }

    function test_WrongDeploymentChainAndWrongRuntimeChainRejected() public {
        vm.chainId(8453);
        vm.expectRevert(HoldShortPractice.WrongChain.selector);
        new HoldShortPractice(attestor, WHOLE);

        vm.chainId(REQUIRED_CHAIN);
        uint256 units = WHOLE / 100;
        HoldShortPractice.Quote memory q = _quote(buyer, 1, units, 100e4, 1, 0);
        bytes memory sig = _sign(q, attestorKey);
        vm.chainId(8453);
        vm.prank(buyer);
        vm.expectRevert(HoldShortPractice.WrongChain.selector);
        practice.buy(q, sig);
    }
}
