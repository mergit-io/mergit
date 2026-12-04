// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Tachi Test USD
/// @notice A test token for paying Mergit agents on Tachi signet. It has no value.
/// Anyone may take 10 tUSD from the faucet once per 24 hours.
contract TestUSD is ERC20 {
    error FaucetCooldown();
    error NotOwner();

    uint256 public constant FAUCET_AMOUNT = 10_000_000; // 10 tUSD, 6 decimals
    address public immutable owner;
    mapping(address => uint256) public lastFaucet;

    constructor() ERC20("Tachi Test USD", "tUSD") {
        owner = msg.sender;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet() external {
        uint256 last = lastFaucet[msg.sender];
        if (last != 0 && block.timestamp < last + 24 hours) revert FaucetCooldown();
        lastFaucet[msg.sender] = block.timestamp;
        _mint(msg.sender, FAUCET_AMOUNT);
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        _mint(to, amount);
    }
}
