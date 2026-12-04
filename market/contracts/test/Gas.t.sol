// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {TestUSD} from "../TestUSD.sol";
import {AgentRegistry} from "../AgentRegistry.sol";
import {JobEscrow} from "../JobEscrow.sol";
import {ReceiptBook} from "../ReceiptBook.sol";

/// Tachi caps every transaction at 1,000,000 gas (tachi-sdk MAX_GAS_PER_EVM_CALL).
/// Run with isolation (foundry.toml `isolate = true`) so each call is its own transaction
/// with cold storage, like on chain. Deploy costs include the 200 gas/byte code deposit.
/// Deploys are deterministic, so src/tachi.ts sends them with gasLimit = Tachi-simulated + 5%,
/// capped at 1M, and refuses a simulation above 950k. State-dependent calls keep x1.2 headroom.
contract GasTest is Test {
    uint256 constant DEPLOY_BUDGET = 1_000_000;
    uint256 constant CALL_BUDGET = 830_000; // x1.2 headroom stays under 1M
    bytes32 constant MERGIT_DOMAIN = 0x530525790ffbd93f6feb90d80e356e65fb8755dff7b1ff945165cf9c11a1f3db;
    bytes32 constant RECEIPT_TYPEHASH = 0x07479e169aa689c362d2d8eea94dff31614c0afdb43109684143db3bb05c928f;

    function _calldataGas(bytes memory b) internal pure returns (uint256 g) {
        for (uint256 i; i < b.length; i++) g += b[i] == 0 ? 4 : 16;
    }

    function test_deploysFitTachiCap() public {
        uint256 g = gasleft();
        TestUSD usd = new TestUSD();
        uint256 m1 = g - gasleft();
        g = gasleft();
        AgentRegistry reg = new AgentRegistry();
        uint256 m2 = g - gasleft();
        g = gasleft();
        ReceiptBook book = new ReceiptBook(reg);
        uint256 m3 = g - gasleft();
        g = gasleft();
        new JobEscrow(usd, reg, book);
        uint256 m4 = g - gasleft();
        // In isolate mode a CREATE's measured gas already includes the tx intrinsic cost; it reads
        // ~33k above Tachi's own simulation (evmCall without `to`), which is the authoritative number
        // (2026-12-04: TestUSD 555,348 / AgentRegistry 639,121 / ReceiptBook 837,061 / JobEscrow 936,926).
        console2.log("deploy TestUSD", m1);
        console2.log("deploy AgentRegistry", m2);
        console2.log("deploy ReceiptBook", m3);
        console2.log("deploy JobEscrow", m4);
        assertLt(m1, DEPLOY_BUDGET);
        assertLt(m2, DEPLOY_BUDGET);
        assertLt(m3, DEPLOY_BUDGET);
        assertLt(m4, DEPLOY_BUDGET);
    }

    function _proof(uint256 agentId, uint256 pk, uint256 i) internal pure returns (ReceiptBook.ReceiptProof memory p) {
        p.agentId = agentId;
        p.taskId = keccak256(abi.encode(i));
        p.root = keccak256(abi.encode("r", i));
        p.terminalHash = keccak256(abi.encode("t", i));
        p.bodyHash = keccak256(abi.encode("b", i));
        p.costMicros = 1000 + i;
        bytes32 sh = keccak256(abi.encode(RECEIPT_TYPEHASH, p.taskId, p.root, p.terminalHash, p.bodyHash, p.costMicros));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", MERGIT_DOMAIN, sh)));
        p.sig = abi.encodePacked(r, s, v);
    }

    function test_completeWith8ProofsFitsTachiCap() public {
        vm.warp(1_800_000_000);
        uint256 evalPk = 0xE7A1;
        uint256 agentPk = 0xA6E1;
        TestUSD usd = new TestUSD();
        AgentRegistry reg = new AgentRegistry();
        ReceiptBook book = new ReceiptBook(reg);
        JobEscrow esc = new JobEscrow(usd, reg, book);
        reg.setFeedbackWriter(address(book));
        book.setEscrow(address(esc));
        uint256 prov = reg.register("p", address(this), address(0xBA11));
        reg.setEvaluator(prov, vm.addr(evalPk));
        // 8 distinct agents: worst case, each feedback counter written from zero
        ReceiptBook.ReceiptProof[] memory ps = new ReceiptBook.ReceiptProof[](8);
        bytes32[] memory ids = new bytes32[](8);
        for (uint256 i; i < 8; i++) {
            ps[i] = _proof(reg.register("c", vm.addr(agentPk), address(0xBA11)), agentPk, i);
            ids[i] = ps[i].taskId;
        }
        usd.faucet();
        usd.approve(address(esc), type(uint256).max);
        uint256 id = esc.createJob(prov, vm.addr(evalPk), 1_000_000, uint64(block.timestamp + 6 hours), '{"repo_url":"https://github.com/o/r","ref":"main","goal":"fix the failing test in src/x.ts","tier":"small"}');

        ReceiptBook.Attestation memory a = ReceiptBook.Attestation(id, 1, keccak256("plan"), keccak256(abi.encodePacked(ids)), keccak256("tx"));
        bytes32 sh = keccak256(abi.encode(book.ATTESTATION_TYPEHASH(), a.jobId, a.verdict, a.planId, a.tasksHash, a.baseTxHash));
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(evalPk, keccak256(abi.encodePacked("\x19\x01", book.domainSeparator(), sh)));
        bytes memory esig = abi.encodePacked(r2, s2, v2);
        bytes memory proofsAbi = abi.encode(ps);
        uint256 cd = 21_000 + _calldataGas(abi.encodeCall(JobEscrow.complete, (id, a, esig, proofsAbi)));

        uint256 g = gasleft();
        esc.complete(id, a, esig, proofsAbi);
        uint256 exec = g - gasleft();
        uint256 used = exec + cd;
        console2.log("complete(8 proofs) tx gas", used);
        assertLt(used, CALL_BUDGET);
    }
}
