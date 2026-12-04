// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {ReceiptBook} from "./ReceiptBook.sol";

/// @title JobEscrow
/// @notice ERC-8183-style job escrow on Tachi (Bitcoin). A client escrows tUSD for a
/// provider agent and names an evaluator. The job pays out only if:
///  - the evaluator signs an EIP-712 attestation for this exact job, and
///  - ReceiptBook verifies a Mergit receipt signature for every task in it, each
///    recovering to the runtime key registered for that agent.
/// So the evaluator cannot invent work: it can only attest receipts the agents signed.
/// Fail/Declined refunds the client in full; after expiry anyone can refund the client.
contract JobEscrow {
    enum State { None, Funded, Completed, Rejected, Expired }

    struct Job {
        address client;
        uint64 expiry;
        State state;
        address evaluator;
        uint256 providerAgentId;
        uint256 amount;
        bytes32 deliverable;
    }

    error BadExpiry();
    error SpecTooLong();
    error ZeroAmount();
    error ZeroEvaluator();
    error UnknownAgent();
    error NotFunded();
    error Expired();
    error NotExpired();
    error WrongJob();
    error BadVerdict();
    error TransferFailed();

    event JobCreated(uint256 indexed jobId, address indexed client, uint256 indexed providerAgentId, address evaluator, uint256 amount, uint64 expiry);
    event JobCompleted(uint256 indexed jobId, bytes32 planId, bytes32 tasksHash, bytes32 baseTxHash, address payout);
    event JobRejected(uint256 indexed jobId, uint8 verdict, bytes32 baseTxHash);
    event JobExpired(uint256 indexed jobId);

    IERC20 public immutable token;
    AgentRegistry public immutable registry;
    ReceiptBook public immutable book;

    uint256 public nextJobId = 1;
    mapping(uint256 => Job) public jobs;
    mapping(uint256 => string) public specOf; // job spec JSON: {repo_url, ref, goal, tier}

    constructor(IERC20 token_, AgentRegistry registry_, ReceiptBook book_) {
        token = token_;
        registry = registry_;
        book = book_;
    }

    function createJob(uint256 providerAgentId, address evaluator, uint256 amount, uint64 expiry, string calldata spec)
        external
        returns (uint256 id)
    {
        if (amount == 0) revert ZeroAmount();
        if (evaluator == address(0)) revert ZeroEvaluator();
        if (bytes(spec).length > 512) revert SpecTooLong();
        if (expiry < block.timestamp + 6 hours || expiry > block.timestamp + 72 hours) revert BadExpiry();
        if (providerAgentId == 0 || providerAgentId >= registry.nextAgentId()) revert UnknownAgent();
        id = nextJobId++;
        jobs[id] = Job(msg.sender, expiry, State.Funded, evaluator, providerAgentId, amount, bytes32(0));
        specOf[id] = spec;
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        emit JobCreated(id, msg.sender, providerAgentId, evaluator, amount, expiry);
    }

    function _open(uint256 jobId, ReceiptBook.Attestation calldata a, bytes calldata evaluatorSig) internal view returns (Job storage j) {
        j = jobs[jobId];
        if (j.state != State.Funded) revert NotFunded();
        if (a.jobId != jobId) revert WrongJob();
        book.checkAttestation(j.evaluator, j.providerAgentId, a, evaluatorSig);
    }

    function _pay(address to, uint256 amount) internal {
        if (!token.transfer(to, amount)) revert TransferFailed();
    }

    /// @param proofsAbi abi.encode(ReceiptBook.ReceiptProof[]), task ids in the order hashed into att.tasksHash.
    function complete(uint256 jobId, ReceiptBook.Attestation calldata a, bytes calldata evaluatorSig, bytes calldata proofsAbi) external {
        if (a.verdict != 1) revert BadVerdict();
        Job storage j = _open(jobId, a, evaluatorSig);
        if (block.timestamp >= j.expiry) revert Expired();
        j.state = State.Completed;
        j.deliverable = a.tasksHash;
        book.consume(jobId, j.providerAgentId, j.evaluator, a.tasksHash, a.baseTxHash, proofsAbi);
        address payout = registry.payoutOf(j.providerAgentId);
        _pay(payout, j.amount);
        emit JobCompleted(jobId, a.planId, a.tasksHash, a.baseTxHash, payout);
    }

    function reject(uint256 jobId, ReceiptBook.Attestation calldata a, bytes calldata evaluatorSig) external {
        if (a.verdict != 2 && a.verdict != 3) revert BadVerdict();
        Job storage j = _open(jobId, a, evaluatorSig);
        j.state = State.Rejected;
        _pay(j.client, j.amount);
        if (a.verdict == 2) book.recordFail(j.providerAgentId, j.evaluator, a.baseTxHash);
        emit JobRejected(jobId, a.verdict, a.baseTxHash);
    }

    function claimExpired(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.state != State.Funded) revert NotFunded();
        if (block.timestamp < j.expiry) revert NotExpired();
        j.state = State.Expired;
        _pay(j.client, j.amount);
        emit JobExpired(jobId);
    }
}
