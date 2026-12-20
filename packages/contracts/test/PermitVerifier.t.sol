// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {PermitVerifier} from "../src/PermitVerifier.sol";
import {PermitFixture} from "./PermitFixture.sol";

contract PermitHarness is PermitVerifier {
    constructor(address signer, Mode mode) PermitVerifier(signer, mode) {}

    function fund(CampaignTerms calldata t, MerchantPermit calldata p, bytes calldata sig)
        external
        payable
    {
        _authorizeCampaign(t, p, sig);
    }

    function pay(OrderPermit calldata p, bytes calldata sig) external payable {
        _authorizeOrder(p, sig);
    }
}

contract PermitVerifierTest is PermitFixture {
    PermitHarness private verifier;

    function setUp() public {
        VM.warp(1_000);
        VM.deal(OWNER, 100);
        VM.deal(BUYER, 100);
        verifier = new PermitHarness(VM.addr(TEST_SIGNER), PermitVerifier.Mode.Wallet);
    }

    function testMerchantCannotChangeFundingOrTerms() public {
        PermitVerifier.CampaignTerms memory t = _terms("a");
        PermitVerifier.MerchantPermit memory p = _merchant(verifier, t);
        bytes memory sig = _sign(verifier.merchantDigest(p));
        VM.expectRevert(PermitVerifier.InvalidPermit.selector);
        VM.prank(OWNER);
        verifier.fund{value: 8}(t, p, sig);
        t.holdSeconds++;
        VM.expectRevert(PermitVerifier.InvalidPermit.selector);
        VM.prank(OWNER);
        verifier.fund{value: 10}(t, p, sig);
        t.holdSeconds--;
        VM.prank(OWNER);
        verifier.fund{value: 10}(t, p, sig);
        assert(verifier.nonceUsed(p.nonce));
        assert(verifier.merchantScopeOf(OWNER) == t.merchantScope);
    }

    function testOwnerCannotChangeIdentityScopeAcrossCampaigns() public {
        PermitHarness target = new PermitHarness(VM.addr(TEST_SIGNER), PermitVerifier.Mode.MeId);
        PermitVerifier.CampaignTerms memory t = _terms("a");
        t.mode = 1;
        t.merchantScope = "scope-one";
        PermitVerifier.MerchantPermit memory p = _merchant(target, t);
        bytes memory sig = _sign(target.merchantDigest(p));
        VM.prank(OWNER);
        target.fund{value: 10}(t, p, sig);
        t.campaignId = "b";
        t.merchantScope = "scope-two";
        p = _merchant(target, t);
        sig = _sign(target.merchantDigest(p));
        VM.expectRevert(PermitVerifier.WrongScope.selector);
        VM.prank(OWNER);
        target.fund{value: 10}(t, p, sig);
    }

    function testOrderBoundToBuyerContractNetworkAndReferrer() public {
        PermitVerifier.OrderPermit memory p = _order(verifier, "a", "one");
        bytes memory sig = _sign(verifier.orderDigest(p));
        VM.expectRevert(PermitVerifier.WrongCaller.selector);
        VM.prank(OWNER);
        verifier.pay{value: 20}(p, sig);
        PermitHarness other = new PermitHarness(VM.addr(TEST_SIGNER), PermitVerifier.Mode.Wallet);
        VM.expectRevert(PermitVerifier.InvalidSigner.selector);
        VM.prank(BUYER);
        other.pay{value: 20}(p, sig);
        uint256 original = block.chainid;
        VM.chainId(original + 1);
        VM.expectRevert(PermitVerifier.InvalidSigner.selector);
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
        VM.chainId(original);
        p.referrer = address(0x400);
        VM.expectRevert(PermitVerifier.InvalidSigner.selector);
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
        assert(!verifier.nonceUsed(p.nonce));
    }

    function testExpiredOrRepeatedPermitIsRejected() public {
        PermitVerifier.OrderPermit memory p = _order(verifier, "a", "one");
        bytes memory sig = _sign(verifier.orderDigest(p));
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
        VM.expectRevert(PermitVerifier.NonceAlreadyUsed.selector);
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
        VM.warp(p.deadline);
        VM.expectRevert(PermitVerifier.PermitExpired.selector);
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
    }

    function testWalletTagIsCheckedEvenWhenSigned() public {
        PermitVerifier.OrderPermit memory p = _order(verifier, "a", "one");
        p.buyerTag = "different";
        bytes memory sig = _sign(verifier.orderDigest(p));
        VM.expectRevert(PermitVerifier.WrongScope.selector);
        VM.prank(BUYER);
        verifier.pay{value: 20}(p, sig);
    }
}
