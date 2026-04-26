// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {JPYCTransferExecutor} from "../src/JPYCTransferExecutor.sol";

interface IPolygonJPYC {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function nonces(address owner) external view returns (uint256);
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract JPYCPolygonForkTest is Test {
    address private constant POLYGON_JPYC = 0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29;
    bytes32 private constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );

    uint256 private constant OWNER_KEY = 0xA11CE;
    address private owner;
    address private relayer = address(0xBEEF);
    address private recipient = address(0xCAFE);
    address private treasury = address(0xFEE);

    IPolygonJPYC private jpyc = IPolygonJPYC(POLYGON_JPYC);
    JPYCTransferExecutor private executor;

    function setUp() public {
        string memory rpcUrl = vm.envString("JPYC_POLYGON_FORK_RPC_URL");
        vm.createSelectFork(rpcUrl);
        owner = vm.addr(OWNER_KEY);
        executor = new JPYCTransferExecutor(POLYGON_JPYC, relayer, treasury);
    }

    function testPolygonJPYCPermitMetadataExists() public view {
        require(POLYGON_JPYC.code.length > 0, "Polygon JPYC bytecode missing");
        bytes memory tokenName = bytes(jpyc.name());
        require(tokenName.length > 0, "name missing");
        require(keccak256(bytes(jpyc.symbol())) == keccak256("JPYC"), "unexpected symbol");
        require(jpyc.decimals() == 18, "unexpected decimals");
        jpyc.nonces(owner);
    }

    function testExecutorTransfersRealPolygonJPYCWithPermitOnFork() public {
        uint256 amount = 1_000;
        uint256 fee = 3;
        uint256 deadline = block.timestamp + 1 hours;
        deal(POLYGON_JPYC, owner, amount + fee, true);

        (uint8 v, bytes32 r, bytes32 s) = signPermit(amount + fee, deadline);

        vm.prank(relayer);
        executor.executeTransferWithPermit(owner, recipient, amount, fee, deadline, v, r, s);

        require(jpyc.balanceOf(recipient) == amount, "recipient should receive amount");
        require(jpyc.balanceOf(treasury) == fee, "treasury should receive fee");
        require(jpyc.balanceOf(owner) == 0, "owner should pay amount plus fee");
    }

    function signPermit(uint256 value, uint256 deadline)
        private
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(
            abi.encode(
                PERMIT_TYPEHASH, owner, address(executor), value, jpyc.nonces(owner), deadline
            )
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", polygonJpycDomainSeparator(), structHash));
        return vm.sign(OWNER_KEY, digest);
    }

    function polygonJpycDomainSeparator() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256(bytes(jpyc.name())),
                keccak256(bytes("1")),
                block.chainid,
                POLYGON_JPYC
            )
        );
    }
}
