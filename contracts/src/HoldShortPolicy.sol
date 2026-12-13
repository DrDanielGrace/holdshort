// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHoldShortExchange} from "./MockExchange.sol";

/// @title HoldShortPolicy (prototype, mock assets only)
/// @notice Minimal dedicated policy contract for one-use, capped mock sales.
/// An owner arms a single rule bound to one incident type + vehicle, one token
/// pair, one exact mock exchange, a fixed unit cap, a percentage-of-balance
/// cap (basis points), a minimum output per whole unit, and a deadline.
/// A separate simulation verifier (never the executor, never the owner) signs
/// short-lived EIP-712 incident proofs. Proceeds go only to the owner.
/// The cap is checked before balance/allowance so a CapExceeded revert proves
/// the rule itself rejected the request. Authority never increases after arming.
/// A compromised verifier could misclassify an event within the enforced cap;
/// a contract cannot independently prove an FAA event or prevent losses.
contract HoldShortPolicy is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Rule {
        address owner;
        address executor;
        bytes32 incidentType;
        bytes32 vehicle;
        address tokenIn;
        address tokenOut;
        address exchange;
        uint256 maxUnits; // snapshot cap in tokenIn raw units, fixed at arming
        uint256 pctBps; // chosen percentage of current balance at execution (<=10000)
        uint256 minOutPerWholeUnit; // tokenOut raw units per 1e8 tokenIn raw units
        uint64 deadline;
        bool revoked;
        bool paused;
        bool used;
    }

    struct IncidentProof {
        address owner;
        uint256 ruleId;
        bytes32 eventId;
        bytes32 evidenceHash;
        bytes32 incidentType;
        bytes32 vehicle;
        bytes32 scenarioId;
        uint64 issuedAt;
        uint64 validUntil;
    }

    bytes32 public constant PROOF_TYPEHASH = keccak256(
        "IncidentProof(address owner,uint256 ruleId,bytes32 eventId,bytes32 evidenceHash,bytes32 incidentType,bytes32 vehicle,bytes32 scenarioId,uint64 issuedAt,uint64 validUntil)"
    );

    address public immutable verifier;

    uint256 public nextRuleId = 1;
    mapping(uint256 => Rule) public rules;
    mapping(bytes32 => bool) public cancelledScenario;
    mapping(address => mapping(bytes32 => bool)) public ownerIncidentUsed;

    // Errors
    error NotRuleOwner();
    error NotVerifier();
    error RuleNotFound();
    error RuleRevoked();
    error RulePaused();
    error RuleExpired();
    error RuleAlreadyUsed();
    error NotExecutor();
    error ZeroAmount();
    error ZeroAddress();
    error InvalidPct();
    error InvalidExpiry();
    error CapExceeded(uint256 requested, uint256 allowed);
    error InvalidProofSignature();
    error ProofExpired();
    error ProofNotYetValid();
    error ProofScopeMismatch();
    error ScenarioCancelledProof();
    error IncidentAlreadyExecuted();
    error InsufficientBalance();
    error InsufficientAllowance();
    error BelowMinOutput(uint256 quoted, uint256 required);

    // Events
    event RuleCreated(
        uint256 indexed ruleId,
        address indexed owner,
        address indexed executor,
        bytes32 incidentType,
        bytes32 vehicle,
        address tokenIn,
        address tokenOut,
        address exchange,
        uint256 maxUnits,
        uint256 pctBps,
        uint256 minOutPerWholeUnit,
        uint64 deadline
    );
    event RuleRevokedEvent(uint256 indexed ruleId, address indexed owner);
    event RulePausedUpdated(uint256 indexed ruleId, bool paused);
    event ScenarioInvalidated(bytes32 indexed scenarioId);
    event Executed(
        uint256 indexed ruleId,
        address indexed owner,
        bytes32 indexed eventId,
        address executor,
        uint256 amountIn,
        uint256 amountOut
    );

    constructor(address verifier_) EIP712("HoldShortSimulationVerifier", "1") {
        if (verifier_ == address(0)) revert ZeroAddress();
        verifier = verifier_;
    }

    // ---------------- Owner control ----------------

    function createRule(
        address executor,
        bytes32 incidentType,
        bytes32 vehicle,
        address tokenIn,
        address tokenOut,
        address exchange,
        uint256 maxUnits,
        uint256 pctBps,
        uint256 minOutPerWholeUnit,
        uint64 deadline
    ) external returns (uint256 ruleId) {
        if (executor == address(0) || tokenIn == address(0) || tokenOut == address(0) || exchange == address(0)) {
            revert ZeroAddress();
        }
        if (maxUnits == 0) revert ZeroAmount();
        if (pctBps == 0 || pctBps > 10_000) revert InvalidPct();
        if (deadline <= block.timestamp) revert InvalidExpiry();

        ruleId = nextRuleId++;
        Rule storage r = rules[ruleId];
        r.owner = msg.sender;
        r.executor = executor;
        r.incidentType = incidentType;
        r.vehicle = vehicle;
        r.tokenIn = tokenIn;
        r.tokenOut = tokenOut;
        r.exchange = exchange;
        r.maxUnits = maxUnits;
        r.pctBps = pctBps;
        r.minOutPerWholeUnit = minOutPerWholeUnit;
        r.deadline = deadline;

        emit RuleCreated(
            ruleId, msg.sender, executor, incidentType, vehicle, tokenIn, tokenOut, exchange, maxUnits, pctBps,
            minOutPerWholeUnit, deadline
        );
    }

    /// @notice Revocation works even while paused. Revoking a rule is not the
    /// same as removing token allowance — owners manage both separately.
    function revokeRule(uint256 ruleId) external {
        Rule storage r = _rule(ruleId);
        if (msg.sender != r.owner) revert NotRuleOwner();
        r.revoked = true;
        emit RuleRevokedEvent(ruleId, r.owner);
    }

    function setPaused(uint256 ruleId, bool paused_) external {
        Rule storage r = _rule(ruleId);
        if (msg.sender != r.owner) revert NotRuleOwner();
        r.paused = paused_;
        emit RulePausedUpdated(ruleId, paused_);
    }

    /// @notice Verifier invalidates superseded proofs (e.g. after recovery).
    function cancelScenario(bytes32 scenarioId) external {
        if (msg.sender != verifier) revert NotVerifier();
        cancelledScenario[scenarioId] = true;
        emit ScenarioInvalidated(scenarioId);
    }

    // ---------------- Views ----------------

    function getRule(uint256 ruleId) external view returns (Rule memory) {
        return rules[ruleId];
    }

    /// @dev Lesser of the snapshot cap and pctBps of the owner's current balance.
    function allowedUnits(uint256 ruleId) public view returns (uint256) {
        Rule storage r = rules[ruleId];
        if (r.owner == address(0)) return 0;
        uint256 pctOfBalance = (IERC20(r.tokenIn).balanceOf(r.owner) * r.pctBps) / 10_000;
        return pctOfBalance < r.maxUnits ? pctOfBalance : r.maxUnits;
    }

    function proofDigest(IncidentProof calldata proof) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    PROOF_TYPEHASH,
                    proof.owner,
                    proof.ruleId,
                    proof.eventId,
                    proof.evidenceHash,
                    proof.incidentType,
                    proof.vehicle,
                    proof.scenarioId,
                    proof.issuedAt,
                    proof.validUntil
                )
            )
        );
    }

    /// @notice Non-reverting pre-flight in the same check order as execute.
    function previewExecute(uint256 ruleId, IncidentProof calldata proof, bytes calldata signature, uint256 amountIn)
        external
        view
        returns (bool ok, string memory reason)
    {
        Rule storage r = rules[ruleId];
        if (r.owner == address(0)) return (false, "rule not found");
        if (r.revoked) return (false, "rule revoked");
        if (r.paused) return (false, "rule paused");
        if (block.timestamp > r.deadline) return (false, "rule expired");
        if (r.used) return (false, "rule already used");
        if (amountIn == 0) return (false, "zero amount");
        if (!_scopeMatches(r, ruleId, proof)) return (false, "proof scope mismatch");
        if (ECDSA.recover(proofDigest(proof), signature) != verifier) return (false, "invalid verifier signature");
        if (block.timestamp > proof.validUntil) return (false, "proof expired");
        if (block.timestamp < proof.issuedAt) return (false, "proof not yet valid");
        if (cancelledScenario[proof.scenarioId]) return (false, "scenario cancelled");
        if (ownerIncidentUsed[r.owner][proof.eventId]) return (false, "incident already executed for owner");
        uint256 allowed = allowedUnits(ruleId);
        if (amountIn > allowed) return (false, "cap exceeded");
        if (IERC20(r.tokenIn).balanceOf(r.owner) < amountIn) return (false, "insufficient balance");
        if (IERC20(r.tokenIn).allowance(r.owner, address(this)) < amountIn) return (false, "insufficient allowance");
        uint256 quoted = IHoldShortExchange(r.exchange).quote(r.tokenIn, r.tokenOut, amountIn);
        uint256 required = (amountIn * r.minOutPerWholeUnit) / 1e8;
        if (quoted < required) return (false, "below minimum output");
        return (true, "");
    }

    // ---------------- Execution ----------------

    function execute(uint256 ruleId, IncidentProof calldata proof, bytes calldata signature, uint256 amountIn)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        Rule storage r = rules[ruleId];
        if (r.owner == address(0)) revert RuleNotFound();
        if (r.revoked) revert RuleRevoked();
        if (r.paused) revert RulePaused();
        if (block.timestamp > r.deadline) revert RuleExpired();
        if (r.used) revert RuleAlreadyUsed();
        if (msg.sender != r.executor) revert NotExecutor();
        if (amountIn == 0) revert ZeroAmount();
        if (!_scopeMatches(r, ruleId, proof)) revert ProofScopeMismatch();
        if (ECDSA.recover(proofDigest(proof), signature) != verifier) revert InvalidProofSignature();
        if (block.timestamp > proof.validUntil) revert ProofExpired();
        if (block.timestamp < proof.issuedAt) revert ProofNotYetValid();
        if (cancelledScenario[proof.scenarioId]) revert ScenarioCancelledProof();
        if (ownerIncidentUsed[r.owner][proof.eventId]) revert IncidentAlreadyExecuted();

        // Cap BEFORE balance/allowance/transfer: a CapExceeded revert proves
        // the rule itself rejected the request, even with valid proof+scope.
        uint256 allowed = allowedUnits(ruleId);
        if (amountIn > allowed) revert CapExceeded(amountIn, allowed);

        if (IERC20(r.tokenIn).balanceOf(r.owner) < amountIn) revert InsufficientBalance();
        if (IERC20(r.tokenIn).allowance(r.owner, address(this)) < amountIn) revert InsufficientAllowance();

        uint256 required = (amountIn * r.minOutPerWholeUnit) / 1e8;
        uint256 quoted = IHoldShortExchange(r.exchange).quote(r.tokenIn, r.tokenOut, amountIn);
        if (quoted < required) revert BelowMinOutput(quoted, required);

        // Consume authorisation before any external token calls.
        r.used = true;
        ownerIncidentUsed[r.owner][proof.eventId] = true;

        IERC20(r.tokenIn).safeTransferFrom(r.owner, address(this), amountIn);
        IERC20(r.tokenIn).forceApprove(r.exchange, amountIn);
        amountOut = IHoldShortExchange(r.exchange).swapExactIn(r.tokenIn, r.tokenOut, amountIn, r.owner);
        if (amountOut < required) revert BelowMinOutput(amountOut, required);

        emit Executed(ruleId, r.owner, proof.eventId, msg.sender, amountIn, amountOut);
    }

    // ---------------- Internals ----------------

    function _scopeMatches(Rule storage r, uint256 ruleId, IncidentProof calldata proof) internal view returns (bool) {
        return proof.owner == r.owner && proof.ruleId == ruleId && proof.incidentType == r.incidentType
            && proof.vehicle == r.vehicle;
    }

    function _rule(uint256 ruleId) internal view returns (Rule storage r) {
        r = rules[ruleId];
        if (r.owner == address(0)) revert RuleNotFound();
    }
}
