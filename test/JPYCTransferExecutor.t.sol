// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {JPYCTransferExecutor} from "../src/JPYCTransferExecutor.sol";

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function prank(address msgSender) external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 revertData) external;
    function sign(uint256 privateKey, bytes32 digest)
        external
        returns (uint8 v, bytes32 r, bytes32 s);
}

interface IERC20Balance {
    function balanceOf(address account) external view returns (uint256);
}

contract MockPermitJPYC {
    string private constant NAME = "Mock JPYC";
    string private constant VERSION = "1";
    uint8 public constant DECIMALS = 18;

    bytes32 public constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );

    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public nonces;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 private immutable CHAIN_ID;
    bytes32 private immutable DOMAIN_SEPARATOR_VALUE;

    constructor() {
        CHAIN_ID = block.chainid;
        DOMAIN_SEPARATOR_VALUE = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256(bytes(NAME)),
                keccak256(bytes(VERSION)),
                CHAIN_ID,
                address(this)
            )
        );
    }

    function name() external pure returns (string memory) {
        return NAME;
    }

    function version() external pure returns (string memory) {
        return VERSION;
    }

    function decimals() external pure returns (uint8) {
        return DECIMALS;
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return DOMAIN_SEPARATOR_VALUE;
    }

    function mint(address account, uint256 amount) external {
        balanceOf[account] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 currentAllowance = allowance[from][msg.sender];
        require(currentAllowance >= amount, "ERC20: insufficient allowance");
        require(balanceOf[from] >= amount, "ERC20: insufficient balance");

        allowance[from][msg.sender] = currentAllowance - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        require(block.timestamp <= deadline, "ERC20Permit: expired deadline");
        uint256 nonce = nonces[owner];
        bytes32 structHash =
            keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, nonce, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR_VALUE, structHash));
        address recovered = ecrecover(digest, v, r, s);
        require(recovered != address(0) && recovered == owner, "ERC20Permit: invalid signature");

        nonces[owner] = nonce + 1;
        allowance[owner][spender] = value;
    }

    function permitDigest(address owner, address spender, uint256 value, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(
            abi.encode(PERMIT_TYPEHASH, owner, spender, value, nonces[owner], deadline)
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR_VALUE, structHash));
    }
}

contract JPYCTransferExecutorTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant OWNER_KEY = 0xA11CE;
    address private owner;
    address private relayer = address(0xBEEF);
    address private recipient = address(0xCAFE);
    address private treasury = address(0xFEE);

    MockPermitJPYC private token;
    JPYCTransferExecutor private executor;

    function setUp() public {
        owner = VM.addr(OWNER_KEY);
        token = new MockPermitJPYC();
        executor = new JPYCTransferExecutor(address(token), relayer, treasury);
        token.mint(owner, 10_000 ether);
    }

    function testRelayerExecutesGaslessTransferWithZeroFeeUsingPermit() public {
        uint256 amount = 1_000 ether;
        uint256 fee = 0;
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = signPermit(amount + fee, deadline);

        VM.prank(relayer);
        executor.executeTransferWithPermit(owner, recipient, amount, fee, deadline, v, r, s);

        require(
            token.balanceOf(recipient) == amount, "recipient should receive full transfer amount"
        );
        require(
            token.balanceOf(treasury) == 0, "treasury should receive no fee during free campaign"
        );
        require(token.nonces(owner) == 1, "permit nonce should be consumed");
    }

    function testRelayerExecutesGaslessTransferAndCollectsJPYCFeeAtomically() public {
        uint256 amount = 1_000 ether;
        uint256 fee = 3 ether;
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = signPermit(amount + fee, deadline);

        VM.prank(relayer);
        executor.executeTransferWithPermit(owner, recipient, amount, fee, deadline, v, r, s);

        require(token.balanceOf(recipient) == amount, "recipient should receive transfer amount");
        require(token.balanceOf(treasury) == fee, "treasury should receive JPYC fee");
        require(
            token.balanceOf(owner) == 10_000 ether - amount - fee,
            "owner should pay amount plus fee"
        );
        require(
            token.allowance(owner, address(executor)) == 0, "allowance should be fully consumed"
        );
    }

    function testRevertsAtomicallyWhenFeeCollectionWouldFail() public {
        uint256 startingBalance = 1_000 ether;
        uint256 amount = 1_000 ether;
        uint256 fee = 3 ether;
        uint256 deadline = block.timestamp + 1 hours;
        MockPermitJPYC lowBalanceToken = new MockPermitJPYC();
        JPYCTransferExecutor lowBalanceExecutor =
            new JPYCTransferExecutor(address(lowBalanceToken), relayer, treasury);
        lowBalanceToken.mint(owner, startingBalance);
        bytes32 digest = lowBalanceToken.permitDigest(
            owner, address(lowBalanceExecutor), amount + fee, deadline
        );
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(OWNER_KEY, digest);

        VM.prank(relayer);
        VM.expectRevert(bytes("ERC20: insufficient balance"));
        lowBalanceExecutor.executeTransferWithPermit(
            owner, recipient, amount, fee, deadline, v, r, s
        );

        require(
            lowBalanceToken.balanceOf(recipient) == 0, "recipient balance should stay unchanged"
        );
        require(lowBalanceToken.balanceOf(treasury) == 0, "treasury balance should stay unchanged");
        require(
            lowBalanceToken.balanceOf(owner) == startingBalance,
            "owner balance should stay unchanged"
        );
        require(
            lowBalanceToken.nonces(owner) == 0,
            "permit nonce should roll back with transfer failure"
        );
    }

    function testOnlyRelayerCanExecute() public {
        uint256 amount = 1_000 ether;
        uint256 fee = 0;
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = signPermit(amount + fee, deadline);

        VM.expectRevert(JPYCTransferExecutor.NotRelayer.selector);
        executor.executeTransferWithPermit(owner, recipient, amount, fee, deadline, v, r, s);
    }

    function signPermit(uint256 value, uint256 deadline)
        private
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 digest = token.permitDigest(owner, address(executor), value, deadline);
        return VM.sign(OWNER_KEY, digest);
    }
}
