// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {NoveraDemoUSD} from "../src/NoveraDemoUSD.sol";
import {NoveraProtocol} from "../src/NoveraProtocol.sol";

contract Deploy is Script {
    error UnsupportedChain(uint256 chainId);

    function run() external returns (NoveraDemoUSD token, NoveraProtocol protocol) {
        if (block.chainid != 10143 && block.chainid != 31337) {
            revert UnsupportedChain(block.chainid);
        }
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        token = new NoveraDemoUSD();
        protocol = new NoveraProtocol(address(token));
        vm.stopBroadcast();
    }
}
