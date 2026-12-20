// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {PermitVerifier} from "../src/PermitVerifier.sol";
import {NoveraSettlement} from "../src/NoveraSettlement.sol";
import {OrderBook} from "../src/OrderBook.sol";
import {RewardLedger} from "../src/RewardLedger.sol";
import {PermitFixture} from "./PermitFixture.sol";

contract WithdrawalReceiver {
    NoveraSettlement private immutable target;
    bytes32 private allocation;
    bool public attempted;
    bool public accepted;

    constructor(NoveraSettlement settlement) {
        target = settlement;
    }

    function collect(bytes32 id) external {
        allocation = id;
        target.withdraw(id);
    }

    receive() external payable {
        if (attempted) return;
        attempted = true;
        (accepted,) = address(target).call(abi.encodeCall(target.withdraw, (allocation)));
    }
}

contract NoveraSettlementTest is PermitFixture {
    NoveraSettlement private settlement;
    bytes32 private constant A = "campaign-a";
    bytes32 private constant B = "campaign-b";

    function setUp() public {
        VM.warp(1_000);
        VM.deal(OWNER, 100);
        VM.deal(BUYER, 100);
        settlement = new NoveraSettlement(VM.addr(TEST_SIGNER), PermitVerifier.Mode.Wallet);
        _fund(A);
        _fund(B);
        _check(20, 0, 0);
    }

    function _fund(bytes32 id) private {
        PermitVerifier.CampaignTerms memory t = _terms(id);
        PermitVerifier.MerchantPermit memory p = _merchant(settlement, t);
        bytes memory sig = _sign(settlement.merchantDigest(p));
        VM.prank(OWNER);
        settlement.createCampaign{value: 10}(t, p, sig);
    }

    function _pay(bytes32 campaignId, bytes32 orderId) private {
        PermitVerifier.OrderPermit memory p = _order(settlement, campaignId, orderId);
        bytes memory sig = _sign(settlement.orderDigest(p));
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
    }

    function _check(uint256 rewards, uint256 escrow, uint256 outstanding) private view {
        assert(settlement.rewardLiability() == rewards);
        assert(settlement.paymentEscrow() == escrow);
        assert(settlement.creditLiability() == outstanding);
        assert(address(settlement).balance == rewards + escrow + outstanding);
        (, RewardLedger.Campaign memory a) = settlement.campaign(A);
        (, RewardLedger.Campaign memory b) = settlement.campaign(B);
        assert(a.available + a.reserved + a.finalized + settlement.reclaimed(A) == 10);
        assert(b.available + b.reserved + b.finalized + settlement.reclaimed(B) == 10);
        assert(a.available + b.available + a.reserved + b.reserved == rewards);
    }

    function _id(bytes32 source, NoveraSettlement.CreditKind kind, uint256 sequence)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(source, kind, sequence));
    }

    function testTwoCampaignsRefundRetryFinalizeAndWithdraw() public {
        _pay(A, "one");
        _check(20, 20, 0);
        PermitVerifier.OrderPermit memory second = _order(settlement, B, "two");
        bytes memory sig = _sign(settlement.orderDigest(second));
        VM.expectRevert(RewardLedger.RewardPending.selector);
        VM.prank(BUYER);
        settlement.pay{value: 20}(second, sig);
        assert(!settlement.nonceUsed(second.nonce));
        assert(BUYER.balance == 80);
        _check(20, 20, 0);

        VM.prank(BUYER);
        settlement.confirmPickup("one");
        VM.prank(OWNER);
        settlement.refund("one");
        _check(20, 0, 20);
        assert(settlement.claimable(BUYER) == 20);
        bytes32 refundId = _id("one", NoveraSettlement.CreditKind.BuyerRefund, 0);
        VM.prank(BUYER);
        settlement.withdraw(refundId);
        assert(BUYER.balance == 100);
        _check(20, 0, 0);

        VM.prank(BUYER);
        settlement.pay{value: 20}(second, sig);
        assert(settlement.nonceUsed(second.nonce));
        VM.prank(BUYER);
        settlement.confirmPickup("two");
        VM.warp(1_060);
        settlement.finalize("two");
        _check(18, 0, 22);
        assert(settlement.claimable(OWNER) == 20);
        assert(settlement.claimable(REFERRER) == 2);
        assert(
            settlement.rewardStatus(second.merchantScope, second.buyerTag)
                == RewardLedger.Status.Finalized
        );

        PermitVerifier.OrderPermit memory repeat = _order(settlement, A, "three");
        sig = _sign(settlement.orderDigest(repeat));
        VM.expectRevert(RewardLedger.RewardAlreadyEarned.selector);
        VM.prank(BUYER);
        settlement.pay{value: 20}(repeat, sig);
        assert(BUYER.balance == 80);

        bytes32 saleId = _id("two", NoveraSettlement.CreditKind.SaleProceeds, 0);
        bytes32 rewardId = _id("two", NoveraSettlement.CreditKind.ReferralReward, 0);
        VM.expectRevert(NoveraSettlement.NotPayee.selector);
        VM.prank(BUYER);
        settlement.withdraw(rewardId);
        VM.prank(REFERRER);
        settlement.withdraw(rewardId);
        VM.expectRevert(NoveraSettlement.NotPayee.selector);
        VM.prank(REFERRER);
        settlement.withdraw(rewardId);
        VM.prank(OWNER);
        settlement.withdraw(saleId);
        assert(REFERRER.balance == 2 && OWNER.balance == 100);
        _check(18, 0, 0);
    }

    function testClosePreservesReservedFundsAndLaterReclaim() public {
        _pay(A, "one");
        VM.expectRevert(OrderBook.SellerOnly.selector);
        settlement.close(A);
        VM.prank(OWNER);
        settlement.close(A);
        VM.prank(OWNER);
        settlement.reclaimAvailable(A);
        _check(12, 20, 8);
        VM.prank(BUYER);
        settlement.cancel("one");
        _check(12, 0, 28);
        VM.prank(OWNER);
        settlement.reclaimAvailable(A);
        _check(10, 0, 30);
        bytes32 first = _id(A, NoveraSettlement.CreditKind.BudgetReclaim, 8);
        bytes32 second = _id(A, NoveraSettlement.CreditKind.BudgetReclaim, 10);
        VM.prank(OWNER);
        settlement.withdraw(second);
        VM.prank(OWNER);
        settlement.withdraw(first);
        _check(10, 0, 20);
        VM.expectRevert(NoveraSettlement.NothingAvailable.selector);
        VM.prank(OWNER);
        settlement.reclaimAvailable(A);
        VM.warp(5_000);
        settlement.close(B);
        assert(settlement.closed(B));
    }

    function testExpiryCreditsBuyerOnce() public {
        _pay(A, "one");
        VM.warp(1_100);
        settlement.expirePickup("one");
        VM.expectRevert(OrderBook.InvalidOrderStatus.selector);
        settlement.expirePickup("one");
        assert(settlement.claimable(BUYER) == 20);
        _check(20, 0, 20);
    }

    function testRejectingPayeeRetainsCreditWithoutBlockingOtherWithdrawals() public {
        PermitVerifier.OrderPermit memory p = _order(settlement, A, "one");
        // This test contract does not accept native transfers.
        p.referrer = address(this);
        bytes memory sig = _sign(settlement.orderDigest(p));
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
        VM.prank(BUYER);
        settlement.confirmPickup("one");
        VM.warp(1_060);
        settlement.finalize("one");
        bytes32 rewardId = _id("one", NoveraSettlement.CreditKind.ReferralReward, 0);
        VM.expectRevert(NoveraSettlement.TransferFailed.selector);
        settlement.withdraw(rewardId);
        (address payee, NoveraSettlement.CreditKind kind, uint256 amount) =
            settlement.credits(rewardId);
        assert(kind == NoveraSettlement.CreditKind.ReferralReward);
        assert(payee == address(this) && amount == 2);
        assert(settlement.claimable(address(this)) == 2);
        _check(18, 0, 22);
        bytes32 saleId = _id("one", NoveraSettlement.CreditKind.SaleProceeds, 0);
        VM.prank(OWNER);
        settlement.withdraw(saleId);
        _check(18, 0, 2);
    }

    function testWithdrawalCallbackCannotCollectTwice() public {
        WithdrawalReceiver receiver = new WithdrawalReceiver(settlement);
        PermitVerifier.OrderPermit memory p = _order(settlement, A, "callback");
        p.referrer = address(receiver);
        bytes memory sig = _sign(settlement.orderDigest(p));
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
        VM.prank(BUYER);
        settlement.confirmPickup(p.orderId);
        VM.warp(1060);
        settlement.finalize(p.orderId);
        bytes32 allocation = _id(p.orderId, NoveraSettlement.CreditKind.ReferralReward, 0);
        receiver.collect(allocation);
        assert(receiver.attempted() && !receiver.accepted());
        assert(address(receiver).balance == 2 && settlement.claimable(address(receiver)) == 0);
        VM.expectRevert(NoveraSettlement.NotPayee.selector);
        receiver.collect(allocation);
        _check(18, 0, 20);
    }

    function testFuzzSettlementAccountingAcrossCampaigns(uint32 choices) public {
        uint256 clock = 1000;
        uint256 rewards = 20;
        uint256 outstanding;
        for (uint256 i; i < 5; ++i) {
            uint256 choice = (choices >> (5 * i)) & 31;
            bytes32 id = bytes32(i + 1);
            address buyer = address(uint160(0x500 + i));
            VM.deal(buyer, 20);
            PermitVerifier.OrderPermit memory p = _order(settlement, (choice & 4) == 0 ? A : B, id);
            p.buyer = buyer;
            p.buyerTag = keccak256(abi.encode(p.merchantScope, buyer));
            bytes memory sig = _sign(settlement.orderDigest(p));
            VM.prank(buyer);
            settlement.pay{value: 20}(p, sig);
            _check(rewards, 20, outstanding);
            assert(
                settlement.rewardStatus(p.merchantScope, p.buyerTag) == RewardLedger.Status.Pending
            );
            uint256 outcome = choice & 3;
            if (outcome == 0) {
                VM.prank(buyer);
                settlement.cancel(id);
            } else if (outcome == 1) {
                clock += 100;
                VM.warp(clock);
                settlement.expirePickup(id);
            } else {
                VM.prank(buyer);
                settlement.confirmPickup(id);
                _check(rewards, 20, outstanding);
                clock += outcome == 2 ? 59 : 60;
                VM.warp(clock);
                if (outcome == 2) {
                    VM.prank(OWNER);
                    settlement.refund(id);
                } else {
                    settlement.finalize(id);
                    rewards -= 2;
                    outstanding += 2;
                }
            }
            outstanding += 20;
            _check(rewards, 0, outstanding);
            assert(
                settlement.rewardStatus(p.merchantScope, p.buyerTag)
                    == (outcome == 3 ? RewardLedger.Status.Finalized : RewardLedger.Status.Unused)
            );
            if ((choice & 8) != 0) {
                bool kept = outcome == 3;
                bytes32 allocation = _id(
                    id,
                    kept
                        ? NoveraSettlement.CreditKind.SaleProceeds
                        : NoveraSettlement.CreditKind.BuyerRefund,
                    0
                );
                VM.prank(kept ? OWNER : buyer);
                settlement.withdraw(allocation);
                outstanding -= 20;
                _check(rewards, 0, outstanding);
            }
            if (outcome == 3 && (choice & 16) != 0) {
                bytes32 allocation = _id(id, NoveraSettlement.CreditKind.ReferralReward, 0);
                VM.prank(REFERRER);
                settlement.withdraw(allocation);
                outstanding -= 2;
                _check(rewards, 0, outstanding);
            }
        }
    }

    function testClosedOfferRejectsUnusedSignedOrder() public {
        PermitVerifier.OrderPermit memory p = _order(settlement, A, "one");
        bytes memory sig = _sign(settlement.orderDigest(p));
        VM.prank(OWNER);
        settlement.close(A);
        VM.expectRevert(NoveraSettlement.CampaignClosed.selector);
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
        assert(!settlement.nonceUsed(p.nonce));
        _check(20, 0, 0);
    }

    function testInconsistentSignedOfferAndPartialPaymentCannotSpendNonce() public {
        PermitVerifier.OrderPermit memory p = _order(settlement, A, "one");
        p.reward++;
        bytes memory sig = _sign(settlement.orderDigest(p));
        VM.expectRevert(PermitVerifier.InvalidPermit.selector);
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
        p.reward--;
        sig = _sign(settlement.orderDigest(p));
        VM.expectRevert(PermitVerifier.InvalidPermit.selector);
        VM.prank(BUYER);
        settlement.pay{value: 19}(p, sig);
        assert(!settlement.nonceUsed(p.nonce));
        _check(20, 0, 0);
        VM.prank(BUYER);
        settlement.pay{value: 20}(p, sig);
        _check(20, 20, 0);
    }
}
