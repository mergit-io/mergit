// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title AgentRegistry
/// @notice A lean ERC-8004 identity + reputation registry for Tachi.
/// Each agent is an ERC-721-style token (ownerOf, tokenURI, Transfer on register) with a
/// runtime key (the key that signs its Mergit receipts) and a payout address.
/// Feedback can only be written by the feedback writer (ReceiptBook), after a job settles
/// against verified receipts or a signed failing verdict, so only validated outcomes reach reputation.
contract AgentRegistry {
    error UnknownAgent();
    error NotAgentOwner();
    error NotFeedbackWriter();
    error FeedbackWriterAlreadySet();
    error NotDeployer();
    error ZeroAddress();

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner, address runtimeKey, address payout);
    event URIUpdated(uint256 indexed agentId, string agentURI);
    event NewFeedback(uint256 indexed agentId, address indexed clientAddress, int128 value, string tag1, string tag2, bytes32 evidence);
    event EvaluatorSet(uint256 indexed agentId, address evaluator);

    struct Agent {
        address owner;
        address runtimeKey;
        address payout;
        uint64 feedbackCount;
    }

    address public immutable deployer;
    address public feedbackWriter;
    uint256 public nextAgentId = 1;
    mapping(uint256 => Agent) internal agents;
    mapping(uint256 => string) internal uris;
    /// The only evaluator whose attestations can settle jobs for this agent (chosen by the agent's owner).
    mapping(uint256 => address) public evaluatorOf;

    constructor() {
        deployer = msg.sender;
    }

    function setFeedbackWriter(address w) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (feedbackWriter != address(0)) revert FeedbackWriterAlreadySet();
        if (w == address(0)) revert ZeroAddress();
        feedbackWriter = w;
    }

    function register(string calldata agentURI, address runtimeKey, address payout) external returns (uint256 id) {
        if (runtimeKey == address(0) || payout == address(0)) revert ZeroAddress();
        id = nextAgentId++;
        agents[id] = Agent(msg.sender, runtimeKey, payout, 0);
        uris[id] = agentURI;
        emit Transfer(address(0), msg.sender, id);
        emit Registered(id, agentURI, msg.sender, runtimeKey, payout);
    }

    function _agent(uint256 id) internal view returns (Agent storage a) {
        a = agents[id];
        if (a.owner == address(0)) revert UnknownAgent();
    }

    function setUri(uint256 id, string calldata agentURI) external {
        if (_agent(id).owner != msg.sender) revert NotAgentOwner();
        uris[id] = agentURI;
        emit URIUpdated(id, agentURI);
    }

    function setEvaluator(uint256 id, address evaluator) external {
        if (_agent(id).owner != msg.sender) revert NotAgentOwner();
        evaluatorOf[id] = evaluator;
        emit EvaluatorSet(id, evaluator);
    }

    function ownerOf(uint256 id) external view returns (address) {
        return _agent(id).owner;
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        _agent(id);
        return uris[id];
    }

    function runtimeKeyOf(uint256 id) external view returns (address) {
        return _agent(id).runtimeKey;
    }

    function payoutOf(uint256 id) external view returns (address) {
        return _agent(id).payout;
    }

    function feedbackCount(uint256 id) external view returns (uint256) {
        return _agent(id).feedbackCount;
    }

    /// @param client who vouches for this outcome: the evaluator that attested it.
    function giveFeedback(uint256 id, address client, int128 value, string calldata tag1, string calldata tag2, bytes32 evidence) external {
        if (msg.sender != feedbackWriter) revert NotFeedbackWriter();
        _agent(id).feedbackCount++;
        emit NewFeedback(id, client, value, tag1, tag2, evidence);
    }
}
