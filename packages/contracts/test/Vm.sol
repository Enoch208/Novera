// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface Vm {
    function expectRevert(bytes4 selector) external;
    function prank(address caller) external;
    function warp(uint256 timestamp) external;
}
