// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface Vm {
    function addr(uint256 key) external pure returns (address);
    function sign(uint256 key, bytes32 digest) external pure returns (uint8, bytes32, bytes32);
    function deal(address account, uint256 balance) external;
    function chainId(uint256 id) external;
    function expectRevert(bytes4 selector) external;
    function prank(address caller) external;
    function warp(uint256 timestamp) external;
}
