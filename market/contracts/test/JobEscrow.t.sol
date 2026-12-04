// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TestUSD} from "../TestUSD.sol";
import {AgentRegistry} from "../AgentRegistry.sol";
import {JobEscrow} from "../JobEscrow.sol";
import {ReceiptBook} from "../ReceiptBook.sol";

contract JobEscrowTest is Test {
    TestUSD usd;
    AgentRegistry reg;
    JobEscrow esc;
    ReceiptBook book;

    uint256 evalPk = 0xE7A1;
    address evaluator;
    uint256 agentPk = 0xA6E1;
    address agentKey;
    address client = address(0xC11E);
    address payout = address(0xBA11);

    uint256 contractorId;
    uint256 coderId;

    bytes32 constant MERGIT_DOMAIN = 0x530525790ffbd93f6feb90d80e356e65fb8755dff7b1ff945165cf9c11a1f3db;
    bytes32 constant RECEIPT_TYPEHASH = 0x07479e169aa689c362d2d8eea94dff31614c0afdb43109684143db3bb05c928f;

    function setUp() public {
        vm.warp(1_800_000_000);
        evaluator = vm.addr(evalPk);
        agentKey = vm.addr(agentPk);
        usd = new TestUSD();
        reg = new AgentRegistry();
        book = new ReceiptBook(reg);
        esc = new JobEscrow(usd, reg, book);
        reg.setFeedbackWriter(address(book));
        book.setEscrow(address(esc));
        contractorId = reg.register("ens:mergit-contractor.mergit.eth", address(this), payout);
        reg.setEvaluator(contractorId, evaluator);
        coderId = reg.register("ens:mergit-coder-1.mergit.eth", agentKey, payout);
        vm.prank(client);
        usd.faucet();
        vm.prank(client);
        usd.approve(address(esc), type(uint256).max);
    }

    // ---------- helpers ----------
    function _job() internal returns (uint256) {
        vm.prank(client);
        return esc.createJob(contractorId, evaluator, 1_000_000, uint64(block.timestamp + 6 hours), '{"tier":"small"}');
    }

    function _proof(uint256 agentId, uint256 pk, bytes32 taskId) internal pure returns (ReceiptBook.ReceiptProof memory p) {
        p.agentId = agentId;
        p.taskId = taskId;
        p.root = keccak256(abi.encode("root", taskId));
        p.terminalHash = keccak256(abi.encode("term", taskId));
        p.bodyHash = keccak256(abi.encode("body", taskId));
        p.costMicros = 1000;
        bytes32 sh = keccak256(abi.encode(RECEIPT_TYPEHASH, p.taskId, p.root, p.terminalHash, p.bodyHash, p.costMicros));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", MERGIT_DOMAIN, sh)));
        p.sig = abi.encodePacked(r, s, v);
    }

    function _tasksHash(ReceiptBook.ReceiptProof[] memory ps) internal pure returns (bytes32) {
        bytes32[] memory ids = new bytes32[](ps.length);
        for (uint256 i; i < ps.length; i++) ids[i] = ps[i].taskId;
        return keccak256(abi.encodePacked(ids));
    }

    function _att(uint256 jobId, uint8 verdict, bytes32 tasksHash) internal pure returns (ReceiptBook.Attestation memory a) {
        a = ReceiptBook.Attestation(jobId, verdict, keccak256("plan"), tasksHash, keccak256("basetx"));
    }

    function _sign(uint256 pk, ReceiptBook.Attestation memory a) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(book.ATTESTATION_TYPEHASH(), a.jobId, a.verdict, a.planId, a.tasksHash, a.baseTxHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", book.domainSeparator(), sh)));
        return abi.encodePacked(r, s, v);
    }

    function _proofs(uint256 n) internal view returns (ReceiptBook.ReceiptProof[] memory ps) {
        ps = new ReceiptBook.ReceiptProof[](n);
        for (uint256 i; i < n; i++) ps[i] = _proof(coderId, agentPk, keccak256(abi.encode("task", i)));
    }

    function _state(uint256 id) internal view returns (JobEscrow.State st) {
        (,, st,,,,) = esc.jobs(id);
    }

    // ---------- receipt domain ----------
    function test_mergitDomainConstants() public view {
        assertEq(book.MERGIT_RECEIPT_DOMAIN_SEPARATOR(), MERGIT_DOMAIN);
        assertEq(book.RECEIPT_TYPEHASH(), RECEIPT_TYPEHASH);
    }

    function test_receiptDigestMatchesViemFixture() public {
        string memory j = vm.readFile("contracts/test/fixtures/receipt.json");
        ReceiptBook.ReceiptProof memory p;
        p.taskId = vm.parseJsonBytes32(j, ".taskId");
        p.root = vm.parseJsonBytes32(j, ".root");
        p.terminalHash = vm.parseJsonBytes32(j, ".terminalHash");
        p.bodyHash = vm.parseJsonBytes32(j, ".bodyHash");
        p.costMicros = vm.parseJsonUint(j, ".costMicros");
        p.sig = vm.parseJsonBytes(j, ".signature");
        bytes32 sh = keccak256(abi.encode(RECEIPT_TYPEHASH, p.taskId, p.root, p.terminalHash, p.bodyHash, p.costMicros));
        assertEq(keccak256(abi.encodePacked("\x19\x01", MERGIT_DOMAIN, sh)), vm.parseJsonBytes32(j, ".digest"));
        // and the contract accepts the viem-signed receipt for an agent whose runtime key is the fixture signer
        p.agentId = reg.register("fixture", vm.parseJsonAddress(j, ".signer"), payout);
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = new ReceiptBook.ReceiptProof[](1);
        ps[0] = p;
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        esc.complete(id, a, _sign(evalPk, a), abi.encode(ps));
        assertEq(book.settledBy(keccak256(abi.encode(address(this), p.taskId))), id);
    }

    // ---------- create ----------
    function test_createPullsFundsAndIsFunded() public {
        uint256 id = _job();
        assertEq(id, 1);
        assertEq(esc.nextJobId(), 2);
        (address c,, JobEscrow.State st, address ev, uint256 prov, uint256 amt,) = esc.jobs(id);
        assertEq(uint8(st), uint8(JobEscrow.State.Funded));
        assertEq(amt, 1_000_000);
        assertEq(c, client);
        assertEq(ev, evaluator);
        assertEq(prov, contractorId);
        assertEq(esc.specOf(id), '{"tier":"small"}');
        assertEq(usd.balanceOf(address(esc)), 1_000_000);
    }

    function test_createRejectsBadExpiry() public {
        vm.startPrank(client);
        vm.expectRevert(JobEscrow.BadExpiry.selector);
        esc.createJob(contractorId, evaluator, 1, uint64(block.timestamp + 6 hours - 1), "");
        vm.expectRevert(JobEscrow.BadExpiry.selector);
        esc.createJob(contractorId, evaluator, 1, uint64(block.timestamp + 72 hours + 1), "");
        vm.stopPrank();
    }

    function test_createRejectsUnknownProviderLongSpecZeroAmount() public {
        vm.startPrank(client);
        vm.expectRevert(JobEscrow.UnknownAgent.selector);
        esc.createJob(99, evaluator, 1, uint64(block.timestamp + 7 hours), "");
        vm.expectRevert(JobEscrow.SpecTooLong.selector);
        esc.createJob(contractorId, evaluator, 1, uint64(block.timestamp + 7 hours), string(new bytes(513)));
        vm.expectRevert(JobEscrow.ZeroAmount.selector);
        esc.createJob(contractorId, evaluator, 0, uint64(block.timestamp + 7 hours), "");
        vm.expectRevert(JobEscrow.ZeroEvaluator.selector);
        esc.createJob(contractorId, address(0), 1, uint64(block.timestamp + 7 hours), "");
        vm.stopPrank();
    }

    // ---------- allowed path ----------
    function test_completePaysProviderAndWritesFeedback() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(2);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        esc.complete(id, a, _sign(evalPk, a), abi.encode(ps));
        assertEq(usd.balanceOf(payout), 1_000_000);
        assertEq(usd.balanceOf(address(esc)), 0);
        (,, JobEscrow.State st,,,, bytes32 deliverable) = esc.jobs(id);
        assertEq(uint8(st), uint8(JobEscrow.State.Completed));
        assertEq(deliverable, a.tasksHash);
        assertEq(reg.feedbackCount(contractorId), 1);
        assertEq(reg.feedbackCount(coderId), 2);
    }

    // ---------- rejected path ----------
    function test_rejectDeclinedRefundsWithoutFeedback() public {
        uint256 id = _job();
        uint256 before = usd.balanceOf(client);
        ReceiptBook.Attestation memory a = _att(id, 3, bytes32(0));
        esc.reject(id, a, _sign(evalPk, a));
        assertEq(usd.balanceOf(client), before + 1_000_000);
        assertEq(uint8(_state(id)), uint8(JobEscrow.State.Rejected));
        assertEq(reg.feedbackCount(contractorId), 0);
    }

    function test_rejectFailRefundsWithFeedback() public {
        uint256 id = _job();
        uint256 before = usd.balanceOf(client);
        ReceiptBook.Attestation memory a = _att(id, 2, bytes32(0));
        esc.reject(id, a, _sign(evalPk, a));
        assertEq(usd.balanceOf(client), before + 1_000_000);
        assertEq(reg.feedbackCount(contractorId), 1);
    }

    function test_rejectNeedsRejectVerdict() public {
        uint256 id = _job();
        ReceiptBook.Attestation memory a = _att(id, 1, bytes32(0));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(JobEscrow.BadVerdict.selector);
        esc.reject(id, a, sig);
    }

    function test_rejectWrongEvaluatorReverts() public {
        uint256 id = _job();
        ReceiptBook.Attestation memory a = _att(id, 3, bytes32(0));
        bytes memory sig = _sign(0xBAD, a);
        vm.expectRevert(ReceiptBook.BadEvaluatorSig.selector);
        esc.reject(id, a, sig);
    }

    // ---------- expiry ----------
    function test_claimExpiredRefundsAfterExpiryOnly() public {
        uint256 id = _job();
        vm.expectRevert(JobEscrow.NotExpired.selector);
        esc.claimExpired(id);
        vm.warp(block.timestamp + 6 hours + 1);
        uint256 before = usd.balanceOf(client);
        vm.prank(address(0xA11));
        esc.claimExpired(id);
        assertEq(usd.balanceOf(client), before + 1_000_000);
        assertEq(uint8(_state(id)), uint8(JobEscrow.State.Expired));
        vm.expectRevert(JobEscrow.NotFunded.selector);
        esc.claimExpired(id);
    }

    function test_noCompleteAfterExpiry() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.warp(block.timestamp + 6 hours + 1);
        vm.expectRevert(JobEscrow.Expired.selector);
        esc.complete(id, a, sig, abi.encode(ps));
    }

    // ---------- forged / replayed completions (Review Focus 3) ----------
    function test_wrongEvaluatorSigReverts() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(0xBAD, a);
        vm.expectRevert(ReceiptBook.BadEvaluatorSig.selector);
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_receiptFromUnregisteredKeyReverts() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = new ReceiptBook.ReceiptProof[](1);
        ps[0] = _proof(coderId, 0xFA4E, keccak256("t"));
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(abi.encodeWithSelector(ReceiptBook.BadReceiptSig.selector, 0));
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_receiptFieldTamperedReverts() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(2);
        ps[1].costMicros = 1; // signature was over 1000
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(abi.encodeWithSelector(ReceiptBook.BadReceiptSig.selector, 1));
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_tasksHashMismatchReverts() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(2);
        ReceiptBook.Attestation memory a = _att(id, 1, keccak256("other"));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(ReceiptBook.TasksHashMismatch.selector);
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_attestationForOtherJobReverts() public {
        uint256 id1 = _job();
        uint256 id2 = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id1, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(JobEscrow.WrongJob.selector);
        esc.complete(id2, a, sig, abi.encode(ps));
    }

    function test_secondCompletionReverts() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        esc.complete(id, a, sig, abi.encode(ps));
        vm.expectRevert(JobEscrow.NotFunded.selector);
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_receiptReusedAcrossJobsReverts() public {
        uint256 id1 = _job();
        uint256 id2 = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a1 = _att(id1, 1, _tasksHash(ps));
        esc.complete(id1, a1, _sign(evalPk, a1), abi.encode(ps));
        ReceiptBook.Attestation memory a2 = _att(id2, 1, _tasksHash(ps));
        bytes memory sig2 = _sign(evalPk, a2);
        vm.expectRevert(abi.encodeWithSelector(ReceiptBook.ReceiptReused.selector, 0));
        esc.complete(id2, a2, sig2, abi.encode(ps));
    }

    function test_proofCountBounds() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory none = new ReceiptBook.ReceiptProof[](0);
        ReceiptBook.Attestation memory a0 = _att(id, 1, _tasksHash(none));
        bytes memory s0 = _sign(evalPk, a0);
        vm.expectRevert(ReceiptBook.BadProofCount.selector);
        esc.complete(id, a0, s0, abi.encode(none));
        ReceiptBook.ReceiptProof[] memory nine = _proofs(9);
        ReceiptBook.Attestation memory a9 = _att(id, 1, _tasksHash(nine));
        bytes memory s9 = _sign(evalPk, a9);
        vm.expectRevert(ReceiptBook.BadProofCount.selector);
        esc.complete(id, a9, s9, abi.encode(nine));
    }

    function test_completeNeedsPassVerdict() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 2, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(JobEscrow.BadVerdict.selector);
        esc.complete(id, a, sig, abi.encode(ps));
    }

    // ---------- client protection: refunds never exceed escrow ----------
    function test_refundNeverExceedsEscrow() public {
        uint256 id1 = _job();
        _job();
        ReceiptBook.Attestation memory a = _att(id1, 3, bytes32(0));
        bytes memory sig = _sign(evalPk, a);
        esc.reject(id1, a, sig);
        vm.expectRevert(JobEscrow.NotFunded.selector);
        esc.reject(id1, a, sig);
        assertEq(usd.balanceOf(address(esc)), 1_000_000); // job 2 still fully escrowed
    }

    // ---------- registry & token ----------
    function test_registryOnlyEscrowWritesFeedback() public {
        vm.expectRevert(AgentRegistry.NotFeedbackWriter.selector);
        reg.giveFeedback(coderId, address(this), 100, "a", "b", bytes32(0));
        vm.expectRevert(AgentRegistry.FeedbackWriterAlreadySet.selector);
        reg.setFeedbackWriter(address(1));
    }

    function test_registryErc721Subset() public {
        assertEq(reg.ownerOf(coderId), address(this));
        assertEq(reg.tokenURI(coderId), "ens:mergit-coder-1.mergit.eth");
        assertEq(reg.runtimeKeyOf(coderId), agentKey);
        assertEq(reg.payoutOf(coderId), payout);
        reg.setUri(coderId, "x");
        assertEq(reg.tokenURI(coderId), "x");
        vm.prank(address(0xDEAD));
        vm.expectRevert(AgentRegistry.NotAgentOwner.selector);
        reg.setUri(coderId, "y");
        vm.expectRevert(AgentRegistry.UnknownAgent.selector);
        reg.ownerOf(999);
    }

    // ---------- C1: an evaluator the provider did not choose cannot settle, burn receipts or write reputation ----------
    address attacker = address(0xA77AC);

    function _attackerJob(uint256 provider) internal returns (uint256 id) {
        vm.startPrank(attacker);
        usd.faucet();
        usd.approve(address(esc), type(uint256).max);
        id = esc.createJob(provider, attacker, 1, uint64(block.timestamp + 6 hours), "");
        vm.stopPrank();
    }

    function test_forgedFailFeedbackAgainstOurProviderReverts() public {
        uint256 id = _attackerJob(contractorId); // our provider, attacker as evaluator
        ReceiptBook.Attestation memory a = _att(id, 2, bytes32(0));
        bytes memory sig = _sign(0xA77AC, a);
        vm.expectRevert(ReceiptBook.EvaluatorNotAuthorized.selector);
        esc.reject(id, a, sig);
        assertEq(reg.feedbackCount(contractorId), 0);
    }

    function test_selfEvaluatedProviderCannotUseOurAgentsReceipts() public {
        vm.prank(attacker);
        uint256 x = reg.register("x", attacker, attacker);
        vm.prank(attacker);
        reg.setEvaluator(x, vm.addr(0xA77AC));
        uint256 id = _attackerJob(x);
        vm.prank(attacker);
        // re-point the job's evaluator: attacker created it with evaluator=attacker, so set evaluatorOf to match
        reg.setEvaluator(x, attacker);
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1); // our coder's real receipts
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(0xA77AC, a);
        vm.expectRevert(); // either the signer or the agent binding stops it
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_receiptBurnUnderAnotherOwnerDoesNotBlockOurSettlement() public {
        uint256 attackerPk = 0xBEEF;
        address att = vm.addr(attackerPk);
        // attacker mirrors our coder's runtime key under agents it owns, with itself as evaluator
        vm.startPrank(att);
        uint256 x = reg.register("x", att, att);
        uint256 y = reg.register("copy of coder", agentKey, att);
        reg.setEvaluator(x, att);
        usd.faucet();
        usd.approve(address(esc), type(uint256).max);
        uint256 bad = esc.createJob(x, att, 1, uint64(block.timestamp + 6 hours), "");
        vm.stopPrank();
        ReceiptBook.ReceiptProof[] memory theirs = new ReceiptBook.ReceiptProof[](1);
        theirs[0] = _proof(y, agentPk, keccak256(abi.encode("task", uint256(0))));
        ReceiptBook.Attestation memory ab = _att(bad, 1, _tasksHash(theirs));
        esc.complete(bad, ab, _sign(attackerPk, ab), abi.encode(theirs)); // settles in the attacker's own namespace
        // our job with the same Mergit task still settles
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ours = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ours));
        esc.complete(id, a, _sign(evalPk, a), abi.encode(ours));
        assertEq(uint8(_state(id)), uint8(JobEscrow.State.Completed));
    }

    function test_proofAgentMustShareTheProvidersOwner() public {
        vm.prank(attacker);
        uint256 foreign = reg.register("foreign", agentKey, attacker); // same key, other owner
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = new ReceiptBook.ReceiptProof[](1);
        ps[0] = _proof(foreign, agentPk, keccak256("t-foreign"));
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectRevert(abi.encodeWithSelector(ReceiptBook.AgentNotProviders.selector, 0));
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_feedbackNamesTheEvaluator() public {
        uint256 id = _job();
        ReceiptBook.ReceiptProof[] memory ps = _proofs(1);
        ReceiptBook.Attestation memory a = _att(id, 1, _tasksHash(ps));
        bytes memory sig = _sign(evalPk, a);
        vm.expectEmit(true, true, false, false, address(reg));
        emit AgentRegistry.NewFeedback(contractorId, evaluator, 100, "", "", bytes32(0));
        esc.complete(id, a, sig, abi.encode(ps));
    }

    function test_onlyOwnerSetsEvaluator() public {
        vm.prank(attacker);
        vm.expectRevert(AgentRegistry.NotAgentOwner.selector);
        reg.setEvaluator(contractorId, attacker);
        assertEq(reg.evaluatorOf(contractorId), evaluator);
    }

    function test_bookRefusesZeroEscrow() public {
        ReceiptBook b = new ReceiptBook(reg);
        vm.expectRevert(ReceiptBook.ZeroAddress.selector);
        b.setEscrow(address(0));
    }

    function test_faucetOncePerDay() public {
        vm.startPrank(address(0xF00));
        usd.faucet();
        assertEq(usd.balanceOf(address(0xF00)), 10_000_000);
        vm.expectRevert(TestUSD.FaucetCooldown.selector);
        usd.faucet();
        vm.warp(block.timestamp + 24 hours);
        usd.faucet();
        assertEq(usd.balanceOf(address(0xF00)), 20_000_000);
        vm.stopPrank();
        assertEq(usd.decimals(), 6);
        assertEq(usd.symbol(), "tUSD");
    }
}
