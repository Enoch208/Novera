// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {NoveraSettlement} from "../src/NoveraSettlement.sol";

/// Local fixture for permissionless settlement through an intermediary.
contract FinalizationRelay {
    event Forwarded(bytes32 indexed orderId);

    function settle(NoveraSettlement target, bytes32 orderId) external {
        target.finalize(orderId);
        emit Forwarded(orderId);
    }
}
