// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../src/MockERC20.sol";
import {MockExchange, IHoldShortExchange} from "../src/MockExchange.sol";
import {HoldShortPolicy} from "../src/HoldShortPolicy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// Malicious exchange: tries to re-enter execute() during the swap.
contract ReentrantExchange is IHoldShortExchange {
    using SafeERC20 for IERC20;
    address public immutable tokenIn;
    address public immutable tokenOut;
    HoldShortPolicy public policy;
    uint256 public ruleId;
    HoldShortPolicy.IncidentProof public proof;
    bytes public proofSig;
    bool public reentered;
    bool public innerSucceeded;

    constructor(address in_, address out_) {
        tokenIn = in_;
        tokenOut = out_;
    }

    function arm(HoldShortPolicy p, uint256 id, HoldShortPolicy.IncidentProof calldata pr, bytes calldata sig) external {
        policy = p;
        ruleId = id;
        proof = pr;
        proofSig = sig;
    }

    function quote(address, address, uint256 amountIn) public view returns (uint256) {
        return (amountIn * 250e6) / 1e8;
    }

    function swapExactIn(address, address, uint256 amountIn, address recipient) external returns (uint256) {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        if (!reentered) {
            reentered = true;
            try policy.execute(ruleId, proof, proofSig, amountIn) {
                innerSucceeded = true;
            } catch {}
        }
        uint256 out = quote(tokenIn, tokenOut, amountIn);
        IERC20(tokenOut).transfer(recipient, out);
        return out;
    }
}

contract HoldShortPolicyTest is Test {
    using SafeERC20 for IERC20;

    MockERC20 tokenIn; // MOCK-SPCXc, 8 decimals
    MockERC20 tokenOut; // MOCK-USDC, 6 decimals
    MockExchange exchange; // 250 MOCK-USDC per whole token
    HoldShortPolicy policy;

    address owner = makeAddr("owner");
    address executor = makeAddr("executor");
    address stranger = makeAddr("stranger");
    uint256 verifierKey = 0x1111111111111111111111111111111111111111111111111111111111111111;
    address verifier;

    bytes32 constant INCIDENT = keccak256("FALCON9_SUSPENSION_SIMULATED");
    bytes32 constant VEHICLE = keccak256("FALCON_9");
    bytes32 constant SCENARIO = keccak256("fictional-falcon9-suspension-001");
    bytes32 constant EVENT_ID = keccak256("sim-event-001");
    bytes32 constant EVIDENCE = keccak256("simulated-evidence-hash-001");

    uint256 constant WHOLE = 1e8;

    function setUp() public {
        verifier = vm.addr(verifierKey);
        tokenIn = new MockERC20("MOCK SpaceX via Base (mock)", "MOCK-SPCXc", 8, 100 * WHOLE, owner);
        tokenOut = new MockERC20("MOCK USD Coin (mock)", "MOCK-USDC", 6, 1_000_000e6, address(this));
        exchange = new MockExchange(address(tokenIn), address(tokenOut), 250e6);
        tokenOut.transfer(address(exchange), 1_000_000e6);
        policy = new HoldShortPolicy(verifier);
        vm.prank(owner);
        tokenIn.approve(address(policy), 20 * WHOLE); // exact capped allowance only
    }

    function _rule() internal returns (uint256 id) {
        vm.prank(owner);
        id = policy.createRule(
            executor, INCIDENT, VEHICLE, address(tokenIn), address(tokenOut), address(exchange),
            20 * WHOLE, 2000, 245e6, uint64(block.timestamp + 1 days)
        );
    }

    function _proof(uint256 ruleId) internal view returns (HoldShortPolicy.IncidentProof memory) {
        return HoldShortPolicy.IncidentProof({
            owner: owner,
            ruleId: ruleId,
            eventId: EVENT_ID,
            evidenceHash: EVIDENCE,
            incidentType: INCIDENT,
            vehicle: VEHICLE,
            scenarioId: SCENARIO,
            issuedAt: uint64(block.timestamp),
            validUntil: uint64(block.timestamp + 1 hours)
        });
    }

    function _sign(HoldShortPolicy.IncidentProof memory p, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, policy.proofDigest(p));
        return abi.encodePacked(r, s, v);
    }

    function _signWithChain(HoldShortPolicy.IncidentProof memory p, uint256 chainId_) internal returns (bytes memory) {
        uint256 prev = block.chainid;
        vm.chainId(chainId_);
        bytes memory sig = _sign(p, verifierKey);
        vm.chainId(prev);
        return sig;
    }


    function _exec(uint256 ruleId, HoldShortPolicy.IncidentProof memory proof, uint256 amount) internal returns (uint256) {
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        return policy.execute(ruleId, proof, sig, amount);
    }

    // --- Acceptance centrepiece: 80 rejected by the 20 cap, then 20 settles ---

    function test_CapRejects80_then20Fills_thenReplayRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);

        // 80 > snapshot cap 20 (allowance is also only 20, but cap is checked
        // first, so this revert proves the rule rejected it).
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(HoldShortPolicy.CapExceeded.selector, 80 * WHOLE, 20 * WHOLE));
        policy.execute(ruleId, proof, sig, 80 * WHOLE);
        assertEq(tokenIn.balanceOf(owner), 100 * WHOLE, "balance unchanged after cap rejection");

        vm.prank(executor);
        uint256 out = policy.execute(ruleId, proof, sig, 20 * WHOLE);
        assertEq(out, 5000e6, "20 whole * 250 = 5000 MOCK-USDC");
        assertEq(tokenIn.balanceOf(owner), 80 * WHOLE);
        assertEq(tokenOut.balanceOf(owner), 5000e6);
        assertEq(tokenOut.balanceOf(executor), 0, "proceeds only to owner");

        // Second fill with the same proof is rejected (rule already used).
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.RuleAlreadyUsed.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
        assertEq(tokenIn.balanceOf(owner), 80 * WHOLE, "unchanged on replay");
    }

    function test_DuplicateIncidentAcrossRulesBlocked() public {
        uint256 a = _rule();
        { HoldShortPolicy.IncidentProof memory pa = _proof(a); _exec(a, pa, 20 * WHOLE); }

        uint256 b = _rule();
        HoldShortPolicy.IncidentProof memory p2 = _proof(b); // same EVENT_ID
        bytes memory sig = _sign(p2, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.IncidentAlreadyExecuted.selector);
        policy.execute(b, p2, sig, 20 * WHOLE);
    }

    function test_RevokedRuleCannotExecute_andRevokeWorksWhilePaused() public {
        uint256 ruleId = _rule();
        vm.prank(owner);
        policy.setPaused(ruleId, true);
        vm.prank(owner);
        policy.revokeRule(ruleId); // pause must never prevent revocation

        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.RuleRevoked.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_PausedRuleCannotExecute() public {
        uint256 ruleId = _rule();
        vm.prank(owner);
        policy.setPaused(ruleId, true);
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.RulePaused.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_ExpiredRuleRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.warp(block.timestamp + 2 days);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.RuleExpired.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_StaleProofRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        proof.validUntil = uint64(block.timestamp); // expires now
        bytes memory sig = _sign(proof, verifierKey);
        vm.warp(block.timestamp + 1);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.ProofExpired.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_WrongSignerRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory badSig = _sign(proof, 0x2222222222222222222222222222222222222222222222222222222222222222);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.InvalidProofSignature.selector);
        policy.execute(ruleId, proof, badSig, 20 * WHOLE);
    }

    function test_WrongChainProofRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey); // signed on this chain (31337)
        bytes32 digestHere = policy.proofDigest(proof);
        vm.chainId(84532); // present the same proof on the wrong chain
        assertTrue(digestHere != policy.proofDigest(proof), "EIP-712 domain must bind chain id");
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.InvalidProofSignature.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_PoorPriceRejected() public {
        // Rule demands >=300 MOCK-USDC per whole unit; exchange quotes 250.
        vm.prank(owner);
        uint256 ruleId = policy.createRule(
            executor, INCIDENT, VEHICLE, address(tokenIn), address(tokenOut), address(exchange),
            20 * WHOLE, 2000, 300e6, uint64(block.timestamp + 1 days)
        );
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(HoldShortPolicy.BelowMinOutput.selector, 5000e6, 6000e6));
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_LowerBalanceUsesLesserOfCapAndPct() public {
        uint256 ruleId = _rule(); // pct 20%, cap 20
        vm.prank(owner);
        tokenIn.transfer(stranger, 50 * WHOLE); // balance now 50; 20% = 10
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(HoldShortPolicy.CapExceeded.selector, 20 * WHOLE, 10 * WHOLE));
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_CancelledScenarioRejected() public {
        uint256 ruleId = _rule();
        vm.prank(verifier);
        policy.cancelScenario(SCENARIO);
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.ScenarioCancelledProof.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_WrongVehicleScopeRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        proof.vehicle = keccak256("ATLAS_V");
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.ProofScopeMismatch.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_WrongExecutorRejected() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(stranger);
        vm.expectRevert(HoldShortPolicy.NotExecutor.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_InsufficientAllowanceAfterCapPasses() public {
        uint256 ruleId = _rule();
        vm.prank(owner);
        tokenIn.approve(address(policy), 0);
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(HoldShortPolicy.InsufficientAllowance.selector);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
    }

    function test_NonOwnerCannotRevoke() public {
        uint256 ruleId = _rule();
        vm.prank(stranger);
        vm.expectRevert(HoldShortPolicy.NotRuleOwner.selector);
        policy.revokeRule(ruleId);
    }

    function test_ReentrancyBlocked() public {
        ReentrantExchange evil = new ReentrantExchange(address(tokenIn), address(tokenOut));
        vm.prank(address(exchange));
        tokenOut.transfer(address(evil), 100_000e6);
        vm.prank(owner);
        uint256 ruleId = policy.createRule(
            executor, INCIDENT, VEHICLE, address(tokenIn), address(tokenOut), address(evil),
            20 * WHOLE, 2000, 245e6, uint64(block.timestamp + 1 days)
        );
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        evil.arm(policy, ruleId, proof, sig);

        vm.prank(executor);
        policy.execute(ruleId, proof, sig, 20 * WHOLE);
        assertTrue(evil.reentered(), "exchange attempted re-entry");
        assertFalse(evil.innerSucceeded(), "re-entrant execute must not succeed");
        assertEq(tokenIn.balanceOf(owner), 80 * WHOLE);
        assertEq(tokenOut.balanceOf(owner), 5000e6);
    }

    function test_PreviewMirrorsCapRejection() public {
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        (bool ok80, string memory why80) = policy.previewExecute(ruleId, proof, sig, 80 * WHOLE);
        assertFalse(ok80);
        assertEq(why80, "cap exceeded");
        (bool ok20,) = policy.previewExecute(ruleId, proof, sig, 20 * WHOLE);
        assertTrue(ok20);
    }

    // --- Fuzz: cumulative execution never exceeds the snapshot cap; payout owner-only ---

    function testFuzz_WithinCapSucceedsAndPaysOwnerOnly(uint256 amount) public {
        amount = bound(amount, 1, 20 * WHOLE);
        uint256 ruleId = _rule();
        if (amount > 20 * WHOLE) amount = 20 * WHOLE;
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig2 = _sign(proof, verifierKey);
        vm.prank(executor);
        uint256 out = policy.execute(ruleId, proof, sig2, amount);
        assertEq(tokenOut.balanceOf(owner), out);
        assertEq(tokenOut.balanceOf(executor), 0);
        assertEq(tokenIn.balanceOf(address(policy)), 0);
    }

    function testFuzz_OverCapAlwaysReverts(uint256 amount) public {
        amount = bound(amount, 20 * WHOLE + 1, 10_000 * WHOLE);
        uint256 ruleId = _rule();
        HoldShortPolicy.IncidentProof memory proof = _proof(ruleId);
        bytes memory sig = _sign(proof, verifierKey);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(HoldShortPolicy.CapExceeded.selector, amount, 20 * WHOLE));
        policy.execute(ruleId, proof, sig, amount);
    }
}
