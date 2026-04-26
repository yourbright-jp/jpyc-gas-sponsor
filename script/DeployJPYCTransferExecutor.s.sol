// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {JPYCTransferExecutor} from "../src/JPYCTransferExecutor.sol";

contract DeployJPYCTransferExecutor is Script {
    address public constant POLYGON_JPYC = 0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29;

    function run() external returns (JPYCTransferExecutor executor) {
        address relayer = vm.envAddress("RELAYER_ADDRESS");
        address treasury = vm.envAddress("TREASURY_ADDRESS");

        vm.startBroadcast();
        executor = new JPYCTransferExecutor(POLYGON_JPYC, relayer, treasury);
        vm.stopBroadcast();
    }
}
