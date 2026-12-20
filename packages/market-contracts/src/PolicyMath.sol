// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {INoveraProtocol} from "./INoveraProtocol.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

library PolicyMath {
    function validate(INoveraProtocol.CommissionPolicy calldata policy, address token)
        internal
        pure
    {
        if (policy.rewardToken != token) {
            revert INoveraProtocol.TokenNotAllowed(policy.rewardToken);
        }
        if (policy.commissionBps == 0 || policy.commissionBps > 10_000) {
            revert INoveraProtocol.InvalidCommission(policy.commissionBps);
        }
        uint256 count = policy.maxRewardedAncestors;
        if (count == 0 || count > 5 || policy.weightsBps.length != count) {
            revert INoveraProtocol.InvalidWeights();
        }
        uint256 total;
        for (uint256 i; i < count; ++i) {
            if (policy.weightsBps[i] == 0) revert INoveraProtocol.InvalidWeights();
            total += policy.weightsBps[i];
        }
        if (total != 10_000) revert INoveraProtocol.InvalidWeights();
        if (
            policy.perSaleCap > policy.campaignLiabilityCap || policy.holdSeconds < 60
                || policy.holdSeconds > 90 days
        ) {
            revert INoveraProtocol.InvalidPolicy();
        }
    }

    function reward(uint256 price, INoveraProtocol.CommissionPolicy memory policy)
        internal
        pure
        returns (uint256)
    {
        return Math.min(Math.mulDiv(price, policy.commissionBps, 10_000), policy.perSaleCap);
    }

    function split(uint256 amount, INoveraProtocol.CommissionPolicy memory policy, uint256 count)
        internal
        pure
        returns (uint256[] memory amounts, uint16[] memory weights, uint256 reserved)
    {
        amounts = new uint256[](count);
        weights = new uint16[](count);
        if (count == 0) return (amounts, weights, 0);
        uint256 weightTotal;
        for (uint256 i; i < count; ++i) {
            weightTotal += policy.weightsBps[i];
        }
        bool normalize = policy.shortPathMode == INoveraProtocol.ShortPathMode.Renormalize;
        reserved = normalize ? amount : Math.mulDiv(amount, weightTotal, 10_000);
        uint256 otherWeights;
        uint256 otherAmounts;
        for (uint256 i = 1; i < count; ++i) {
            uint256 weight = normalize
                ? uint256(policy.weightsBps[i]) * 10_000 / weightTotal
                : policy.weightsBps[i];
            weights[i] = uint16(weight);
            amounts[i] = Math.mulDiv(amount, weight, 10_000);
            otherWeights += weight;
            otherAmounts += amounts[i];
        }
        weights[0] = uint16(normalize ? 10_000 - otherWeights : policy.weightsBps[0]);
        amounts[0] = reserved - otherAmounts;
    }
}
