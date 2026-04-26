// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IJPYCWithPermit {
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;

    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Atomic executor for Polygon JPYC gasless transfers.
/// @dev Relayer pays native gas. User signs an EIP-2612 permit for `amount + fee`.
contract JPYCTransferExecutor {
    error InvalidAddress();
    error NotOwner();
    error NotRelayer();
    error Paused();
    error TransferFailed();

    IJPYCWithPermit public immutable JPYC;
    address public owner;
    address public relayer;
    address public treasury;
    bool public paused;

    event TransferExecuted(address indexed from, address indexed to, uint256 amount, uint256 fee);
    event RelayerUpdated(address indexed oldRelayer, address indexed newRelayer);
    event TreasuryUpdated(address indexed oldTreasury, address indexed newTreasury);
    event PausedSet(bool paused);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    modifier onlyOwner() {
        _onlyOwner();
        _;
    }

    modifier onlyRelayer() {
        _onlyRelayer();
        _;
    }

    modifier whenNotPaused() {
        _whenNotPaused();
        _;
    }

    function _onlyOwner() internal view {
        if (msg.sender != owner) revert NotOwner();
    }

    function _onlyRelayer() internal view {
        if (msg.sender != relayer) revert NotRelayer();
    }

    function _whenNotPaused() internal view {
        if (paused) revert Paused();
    }

    constructor(address jpyc_, address relayer_, address treasury_) {
        if (jpyc_ == address(0) || relayer_ == address(0) || treasury_ == address(0)) {
            revert InvalidAddress();
        }
        JPYC = IJPYCWithPermit(jpyc_);
        owner = msg.sender;
        relayer = relayer_;
        treasury = treasury_;
    }

    /// @notice Executes a JPYC transfer and optional JPYC-denominated fee collection atomically.
    /// @param from JPYC holder that signed the permit.
    /// @param to Recipient of the transfer amount.
    /// @param amount JPYC amount delivered to `to`.
    /// @param fee JPYC fee delivered to `treasury`; can be zero for launch sponsorship.
    /// @param deadline Permit deadline.
    function executeTransferWithPermit(
        address from,
        address to,
        uint256 amount,
        uint256 fee,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external onlyRelayer whenNotPaused {
        if (from == address(0) || to == address(0)) revert InvalidAddress();

        uint256 total = amount + fee;
        JPYC.permit(from, address(this), total, deadline, v, r, s);

        if (!JPYC.transferFrom(from, to, amount)) revert TransferFailed();
        if (fee > 0 && !JPYC.transferFrom(from, treasury, fee)) revert TransferFailed();

        emit TransferExecuted(from, to, amount, fee);
    }

    function setRelayer(address newRelayer) external onlyOwner {
        if (newRelayer == address(0)) revert InvalidAddress();
        address oldRelayer = relayer;
        relayer = newRelayer;
        emit RelayerUpdated(oldRelayer, newRelayer);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert InvalidAddress();
        address oldTreasury = treasury;
        treasury = newTreasury;
        emit TreasuryUpdated(oldTreasury, newTreasury);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        address oldOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(oldOwner, newOwner);
    }
}
