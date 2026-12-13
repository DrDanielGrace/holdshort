// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title HoldShortPractice
/// @notice Base Sepolia practice settlement in official Circle test USDC.
/// Positions are non-transferable contract accounting records only. They are
/// not shares, stock tokens, custody, margin, lending or executable market orders.
/// The server attestor signs exact read-only reference-market terms; the wallet
/// always signs and sends its own approval, buy and sell transactions.
contract HoldShortPractice is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Side { Invalid, Buy, Sell }

    struct Quote {
        bytes32 orderId;
        address wallet;
        bytes32 assetId;
        uint8 side;
        uint256 assetUnits;
        uint256 usdcAmount;
        uint256 referenceChainId;
        uint256 referenceBlockNumber;
        bytes32 referenceBlockHash;
        uint256 quoteNonce;
        uint256 positionGeneration;
        uint64 issuedAt;
        uint64 expiresAt;
    }

    struct Position {
        uint256 quantity;
        uint256 principal;
        uint256 generation;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "HoldShortQuote(bytes32 orderId,address wallet,bytes32 assetId,uint8 side,uint256 assetUnits,uint256 usdcAmount,uint256 referenceChainId,uint256 referenceBlockNumber,bytes32 referenceBlockHash,uint256 quoteNonce,uint256 positionGeneration,uint64 issuedAt,uint64 expiresAt)"
    );
    uint256 public constant REQUIRED_CHAIN_ID = 84532;
    uint256 public constant REFERENCE_CHAIN_ID = 8453;
    address public constant OFFICIAL_TEST_USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;

    IERC20 public immutable usdc;
    address public immutable attestor;
    bytes32 public immutable spcxcAssetId;
    uint256 public immutable maxPositionUnits;

    uint256 public totalOpenPrincipal;
    mapping(address => mapping(bytes32 => uint256)) public positionGenerations;
    mapping(address => mapping(bytes32 => Position)) public positions;
    mapping(address => mapping(uint256 => bool)) public usedQuoteNonces;
    mapping(address => mapping(bytes32 => bool)) public usedOrderIds;

    error WrongChain();
    error WrongToken();
    error ZeroAddress();
    error ZeroAmount();
    error AmountTooLarge();
    error UnsupportedAsset();
    error UnsupportedSide();
    error QuoteExpired();
    error QuoteNotYetValid();
    error InvalidQuoteSignature();
    error QuoteWalletMismatch();
    error QuoteNonceUsed();
    error OrderAlreadyUsed();
    error StalePositionGeneration();
    error PositionAlreadyOpen();
    error PositionNotOpen();
    error PositionSizeMismatch();
    error InsufficientBalance();
    error InsufficientAllowance();
    error ReserveShortfall(uint256 availableAfter, uint256 requiredAfter);

    event TradeExecuted(
        bytes32 indexed orderId,
        address indexed wallet,
        bytes32 indexed assetId,
        uint8 side,
        uint256 assetUnits,
        uint256 usdcAmount,
        bytes32 quoteDigest,
        uint256 positionGeneration,
        uint256 referenceBlockNumber,
        bytes32 referenceBlockHash
    );

    constructor(address attestor_, uint256 maxPositionUnits_) EIP712("HoldShortPractice", "1") {
        if (block.chainid != REQUIRED_CHAIN_ID) revert WrongChain();
        if (attestor_ == address(0)) revert ZeroAddress();
        if (maxPositionUnits_ == 0) revert ZeroAmount();
        if (address(OFFICIAL_TEST_USDC).code.length == 0) revert WrongToken();
        usdc = IERC20(OFFICIAL_TEST_USDC);
        attestor = attestor_;
        spcxcAssetId = keccak256("SPCXc");
        maxPositionUnits = maxPositionUnits_;
    }

    function quoteDigest(Quote calldata quote) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            QUOTE_TYPEHASH,
            quote.orderId,
            quote.wallet,
            quote.assetId,
            quote.side,
            quote.assetUnits,
            quote.usdcAmount,
            quote.referenceChainId,
            quote.referenceBlockNumber,
            quote.referenceBlockHash,
            quote.quoteNonce,
            quote.positionGeneration,
            quote.issuedAt,
            quote.expiresAt
        )));
    }

    function positionOf(address wallet) external view returns (Position memory) {
        return positions[wallet][spcxcAssetId];
    }

    function reserveSurplus() external view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        return balance >= totalOpenPrincipal ? balance - totalOpenPrincipal : 0;
    }

    function buy(Quote calldata quote, bytes calldata signature) external nonReentrant {
        _validateQuote(quote, signature, uint8(Side.Buy));
        Position storage existing = positions[msg.sender][quote.assetId];
        if (existing.quantity != 0) revert PositionAlreadyOpen();
        uint256 generation = positionGenerations[msg.sender][quote.assetId];
        if (quote.positionGeneration != generation) revert StalePositionGeneration();
        if (usdc.balanceOf(msg.sender) < quote.usdcAmount) revert InsufficientBalance();
        if (usdc.allowance(msg.sender, address(this)) < quote.usdcAmount) revert InsufficientAllowance();

        usedQuoteNonces[msg.sender][quote.quoteNonce] = true;
        usedOrderIds[msg.sender][quote.orderId] = true;
        positions[msg.sender][quote.assetId] = Position({ quantity: quote.assetUnits, principal: quote.usdcAmount, generation: generation });
        totalOpenPrincipal += quote.usdcAmount;
        usdc.safeTransferFrom(msg.sender, address(this), quote.usdcAmount);
        emit TradeExecuted(
            quote.orderId, msg.sender, quote.assetId, quote.side, quote.assetUnits, quote.usdcAmount,
            quoteDigest(quote), generation, quote.referenceBlockNumber, quote.referenceBlockHash
        );
    }

    function sell(Quote calldata quote, bytes calldata signature) external nonReentrant {
        _validateQuote(quote, signature, uint8(Side.Sell));
        Position storage existing = positions[msg.sender][quote.assetId];
        if (existing.quantity == 0) revert PositionNotOpen();
        if (existing.quantity != quote.assetUnits) revert PositionSizeMismatch();
        uint256 generation = positionGenerations[msg.sender][quote.assetId];
        if (quote.positionGeneration != generation || existing.generation != generation) revert StalePositionGeneration();

        uint256 principal = existing.principal;
        uint256 principalAfter = totalOpenPrincipal - principal;
        uint256 balanceBefore = usdc.balanceOf(address(this));
        if (balanceBefore < quote.usdcAmount) revert ReserveShortfall(0, principalAfter);
        uint256 availableAfter = balanceBefore - quote.usdcAmount;
        if (availableAfter < principalAfter) revert ReserveShortfall(availableAfter, principalAfter);

        usedQuoteNonces[msg.sender][quote.quoteNonce] = true;
        usedOrderIds[msg.sender][quote.orderId] = true;
        delete positions[msg.sender][quote.assetId];
        positionGenerations[msg.sender][quote.assetId] = generation + 1;
        totalOpenPrincipal = principalAfter;
        usdc.safeTransfer(msg.sender, quote.usdcAmount);
        emit TradeExecuted(
            quote.orderId, msg.sender, quote.assetId, quote.side, quote.assetUnits, quote.usdcAmount,
            quoteDigest(quote), generation, quote.referenceBlockNumber, quote.referenceBlockHash
        );
    }

    function _validateQuote(Quote calldata quote, bytes calldata signature, uint8 expectedSide) internal view {
        if (block.chainid != REQUIRED_CHAIN_ID) revert WrongChain();
        if (quote.wallet != msg.sender) revert QuoteWalletMismatch();
        if (quote.assetId != spcxcAssetId) revert UnsupportedAsset();
        if (quote.side != expectedSide) revert UnsupportedSide();
        if (quote.assetUnits == 0 || quote.usdcAmount == 0) revert ZeroAmount();
        if (quote.assetUnits > maxPositionUnits) revert AmountTooLarge();
        if (quote.referenceChainId != REFERENCE_CHAIN_ID) revert WrongChain();
        if (quote.referenceBlockNumber == 0 || quote.referenceBlockHash == bytes32(0)) revert UnsupportedAsset();
        if (block.timestamp < quote.issuedAt) revert QuoteNotYetValid();
        if (block.timestamp >= quote.expiresAt) revert QuoteExpired();
        if (usedQuoteNonces[msg.sender][quote.quoteNonce]) revert QuoteNonceUsed();
        if (usedOrderIds[msg.sender][quote.orderId]) revert OrderAlreadyUsed();
        if (ECDSA.recover(quoteDigest(quote), signature) != attestor) revert InvalidQuoteSignature();
    }
}
