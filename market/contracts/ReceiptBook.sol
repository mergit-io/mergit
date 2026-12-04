// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title ReceiptBook
/// @notice Verifies Mergit execution receipts on Tachi and records the resulting reputation.
/// A receipt is Mergit's own EIP-712 signature, made by the agent's runtime key, in the
/// domain of Mergit's ReceiptRegistry on Base Sepolia. This contract recomputes that digest,
/// recovers the signer, and requires it to be the runtime key registered for the agent in
/// AgentRegistry. Each Mergit task can settle one job only.
/// (Split out of JobEscrow so that each contract deploys under Tachi's 1M gas/tx cap.)
contract ReceiptBook {
    struct ReceiptProof {
        uint256 agentId;
        bytes32 taskId;
        bytes32 root;
        bytes32 terminalHash;
        bytes32 bodyHash;
        uint256 costMicros;
        bytes sig;
    }

    error NotEscrow();
    error NotDeployer();
    error EscrowAlreadySet();
    error BadProofCount();
    error BadEvaluatorSig();
    error TasksHashMismatch();
    error BadReceiptSig(uint256 index);
    error ReceiptReused(uint256 index);

    uint256 public constant MAX_PROOFS = 8;
    bytes32 public constant RECEIPT_TYPEHASH =
        keccak256("Receipt(bytes32 taskId,bytes32 root,bytes32 terminalHash,bytes32 bodyHash,uint256 costMicros)");
    /// EIP712Domain("Mergit", "0", 84532, Mergit ReceiptRegistry). Checked against the live contract in a fork test.
    bytes32 public constant MERGIT_RECEIPT_DOMAIN_SEPARATOR = keccak256(
        abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("Mergit"),
            keccak256("0"),
            uint256(84532),
            address(0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2)
        )
    );

    bytes32 public constant ATTESTATION_TYPEHASH =
        keccak256("Attestation(uint256 jobId,uint8 verdict,bytes32 planId,bytes32 tasksHash,bytes32 baseTxHash)");

    struct Attestation {
        uint256 jobId;
        uint8 verdict; // 1 Pass, 2 Fail, 3 Declined
        bytes32 planId;
        bytes32 tasksHash;
        bytes32 baseTxHash;
    }

    AgentRegistry public immutable registry;
    address public immutable deployer;
    address public escrow;
    mapping(bytes32 => uint256) public settledBy; // Mergit taskId => Tachi jobId

    constructor(AgentRegistry registry_) {
        registry = registry_;
        deployer = msg.sender;
    }

    function setEscrow(address e) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (escrow != address(0)) revert EscrowAlreadySet();
        escrow = e;
    }

    /// EIP-712 domain of the evaluator's attestations: ("MergitJobEscrow", "1", chainid, escrow).
    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("MergitJobEscrow"),
                keccak256("1"),
                block.chainid,
                escrow
            )
        );
    }

    function _attestationDigest(Attestation calldata a) internal view returns (bytes32) {
        bytes32 sh = keccak256(abi.encode(ATTESTATION_TYPEHASH, a.jobId, a.verdict, a.planId, a.tasksHash, a.baseTxHash));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), sh));
    }

    /// Reverts unless `sig` is `evaluator`'s signature over `a`.
    function checkAttestation(address evaluator, Attestation calldata a, bytes calldata sig) external view {
        (address s, ECDSA.RecoverError e,) = ECDSA.tryRecover(_attestationDigest(a), sig);
        if (e != ECDSA.RecoverError.NoError || s != evaluator) revert BadEvaluatorSig();
    }

    function _receiptDigest(ReceiptProof memory p) internal pure returns (bytes32) {
        bytes32 sh = keccak256(abi.encode(RECEIPT_TYPEHASH, p.taskId, p.root, p.terminalHash, p.bodyHash, p.costMicros));
        return keccak256(abi.encodePacked("\x19\x01", MERGIT_RECEIPT_DOMAIN_SEPARATOR, sh));
    }

    function _receiptSigner(ReceiptProof memory p) internal pure returns (address signer) {
        (signer,,) = ECDSA.tryRecover(_receiptDigest(p), p.sig);
    }

    /// Verify every proof, mark its task used, and write reputation. Reverts on any bad proof.
    function consume(uint256 jobId, uint256 providerAgentId, bytes32 tasksHash, bytes32 baseTxHash, bytes calldata proofsAbi)
        external
    {
        if (msg.sender != escrow) revert NotEscrow();
        ReceiptProof[] memory proofs = abi.decode(proofsAbi, (ReceiptProof[]));
        uint256 n = proofs.length;
        if (n == 0 || n > MAX_PROOFS) revert BadProofCount();
        bytes32[] memory ids = new bytes32[](n);
        for (uint256 i; i < n; i++) {
            ReceiptProof memory p = proofs[i];
            address signer = _receiptSigner(p);
            if (signer == address(0) || signer != registry.runtimeKeyOf(p.agentId)) revert BadReceiptSig(i);
            if (settledBy[p.taskId] != 0) revert ReceiptReused(i);
            settledBy[p.taskId] = jobId;
            ids[i] = p.taskId;
        }
        if (keccak256(abi.encodePacked(ids)) != tasksHash) revert TasksHashMismatch();
        registry.giveFeedback(providerAgentId, 100, "mergit-job", "pass", baseTxHash);
        for (uint256 i; i < n; i++) {
            registry.giveFeedback(proofs[i].agentId, 100, "mergit-task", "pass", proofs[i].taskId);
        }
    }

    /// A validated failure (the evaluator attested a failing verdict) is reputation too.
    function recordFail(uint256 providerAgentId, bytes32 baseTxHash) external {
        if (msg.sender != escrow) revert NotEscrow();
        registry.giveFeedback(providerAgentId, 0, "mergit-job", "fail", baseTxHash);
    }
}
