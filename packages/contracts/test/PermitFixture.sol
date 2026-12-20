// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {PermitVerifier} from "../src/PermitVerifier.sol";
import {Vm} from "./Vm.sol";

abstract contract PermitFixture {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant TEST_SIGNER = 12345;
    address internal constant OWNER = address(0x100);
    address internal constant BUYER = address(0x200);
    address internal constant REFERRER = address(0x300);

    function _sign(bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(TEST_SIGNER, digest);
        return abi.encodePacked(r, s, v);
    }

    function _terms(bytes32 id) internal pure returns (PermitVerifier.CampaignTerms memory) {
        return PermitVerifier.CampaignTerms({
            campaignId: id,
            itemCommitment: "item",
            owner: OWNER,
            merchantScope: keccak256(abi.encode(OWNER)),
            mode: 0,
            price: 20,
            reward: 2,
            endsAt: 5_000,
            pickupSeconds: 100,
            holdSeconds: 60,
            policyVersion: 1
        });
    }

    function _merchant(PermitVerifier target, PermitVerifier.CampaignTerms memory t)
        internal
        pure
        returns (PermitVerifier.MerchantPermit memory)
    {
        return PermitVerifier.MerchantPermit({
            owner: t.owner,
            merchantScope: t.merchantScope,
            mode: t.mode,
            termsHash: target.hashCampaignTerms(t),
            fundingAmount: 10,
            nonce: keccak256(abi.encode("merchant", t.campaignId)),
            deadline: 2_000
        });
    }

    function _order(PermitVerifier target, bytes32 campaignId, bytes32 orderId)
        internal
        pure
        returns (PermitVerifier.OrderPermit memory)
    {
        PermitVerifier.CampaignTerms memory t = _terms(campaignId);
        return PermitVerifier.OrderPermit({
            orderId: orderId,
            campaignId: campaignId,
            termsHash: target.hashCampaignTerms(t),
            merchantScope: t.merchantScope,
            buyer: BUYER,
            buyerTag: keccak256(abi.encode(t.merchantScope, BUYER)),
            referrer: REFERRER,
            linkCommitment: "link",
            price: t.price,
            reward: t.reward,
            nonce: keccak256(abi.encode("order", orderId)),
            deadline: 2_000
        });
    }
}
