// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {OrderBook} from "../src/OrderBook.sol";
import {Vm} from "./Vm.sol";

contract OrderBookTest {
    using OrderBook for OrderBook.State;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant SELLER = address(1);
    address private constant BUYER = address(2);
    address private constant REFERRER = address(3);
    bytes32 private constant SHOP = "shop";
    bytes32 private constant TAG = "buyer";
    bytes32 private constant A = "campaign-a";
    bytes32 private constant B = "campaign-b";
    bytes32 private constant ORDER = "order";
    OrderBook.State private book;

    function setUp() public {
        VM.warp(1_000);
        // The first campaign ends before its last possible pickup.
        this.create(A, SELLER, 1_050, 100, 60);
        this.create(B, SELLER, 2_000, 200, 120);
    }

    function create(bytes32 id, address owner, uint64 endsAt, uint32 pickupWindow, uint32 hold)
        external
    {
        OrderBook.Terms memory terms = OrderBook.Terms({
            owner: owner, endsAt: endsAt, pickupSeconds: pickupWindow, holdSeconds: hold
        });
        book.createCampaign(id, SHOP, terms, 20, 2, 10);
    }

    function pay(bytes32 campaignId, bytes32 orderId, address referrer) external {
        book.pay(campaignId, orderId, TAG, referrer, 20);
    }

    function pickup() external {
        book.confirmPickup(ORDER);
    }

    function cancel() external {
        book.cancel(ORDER);
    }

    function expire() external {
        book.expirePickup(ORDER);
    }

    function _pay() private {
        VM.prank(BUYER);
        this.pay(A, ORDER, REFERRER);
    }

    function testInvalidTermsCannotFundCampaign() public {
        VM.expectRevert(OrderBook.InvalidTerms.selector);
        this.create("new", SELLER, 1_000, 100, 60);
        VM.expectRevert(OrderBook.InvalidTerms.selector);
        this.create("new", SELLER, 1_100, 0, 60);
        VM.expectRevert(OrderBook.InvalidTerms.selector);
        this.create("new", SELLER, 1_100, 100, 0);
        VM.expectRevert(OrderBook.InvalidTerms.selector);
        this.create("new", address(0), 1_100, 100, 60);
        VM.expectRevert(OrderBook.InvalidTerms.selector);
        this.create("new", SELLER, type(uint64).max, 100, 60);
        assert(book.rewards.campaigns["new"].available == 0);
    }

    function testRejectsSelfReferralsAndOverlappingRoles() public {
        VM.expectRevert(OrderBook.InvalidParticipants.selector);
        VM.prank(SELLER);
        this.pay(A, ORDER, REFERRER);
        VM.expectRevert(OrderBook.InvalidParticipants.selector);
        VM.prank(BUYER);
        this.pay(A, ORDER, BUYER);
        VM.expectRevert(OrderBook.InvalidParticipants.selector);
        VM.prank(BUYER);
        this.pay(A, ORDER, SELLER);
        VM.expectRevert(OrderBook.InvalidParticipants.selector);
        VM.prank(BUYER);
        this.pay(A, ORDER, address(0));
        assert(book.rewards.campaigns[A].available == 10);
        assert(book.orders[ORDER].status == OrderBook.Status.Unused);
    }

    function testOnlyBuyerCanConfirmOrCancel() public {
        _pay();
        VM.expectRevert(OrderBook.BuyerOnly.selector);
        VM.prank(SELLER);
        this.pickup();
        VM.expectRevert(OrderBook.BuyerOnly.selector);
        VM.prank(REFERRER);
        this.cancel();
        assert(book.orders[ORDER].status == OrderBook.Status.Paid);
        assert(book.orders[ORDER].unlockAt == 0);
        assert(book.rewards.campaigns[A].reserved == 2);
    }

    function testHoldStartsAtPickupEvenAfterCampaignEnds() public {
        _pay();
        assert(book.orders[ORDER].pickupBy == 1_100);
        VM.warp(1_050);
        VM.expectRevert(OrderBook.CampaignEnded.selector);
        VM.prank(BUYER);
        this.pay(A, "another", REFERRER);
        VM.warp(1_099);
        VM.prank(BUYER);
        this.pickup();
        assert(book.orders[ORDER].unlockAt == 1_159);
        assert(book.orders[ORDER].status == OrderBook.Status.Holding);
        VM.expectRevert(OrderBook.InvalidOrderStatus.selector);
        VM.prank(BUYER);
        this.cancel();
        VM.warp(1_100);
        VM.expectRevert(OrderBook.InvalidOrderStatus.selector);
        this.expire();
        assert(book.rewards.locks[SHOP][TAG] == ORDER);
    }

    function testBuyerCancellationRestoresEligibilityBeforeDeadline() public {
        _pay();
        VM.warp(1_099);
        VM.prank(BUYER);
        this.cancel();
        assert(book.orders[ORDER].status == OrderBook.Status.Cancelled);
        assert(book.rewards.campaigns[A].available == 10);
        assert(book.rewards.campaigns[A].reserved == 0);
        VM.prank(BUYER);
        this.pay(B, "retry", REFERRER);
        assert(book.rewards.locks[SHOP][TAG] == "retry");
    }

    function testAnyoneCanExpireAtExactPickupDeadline() public {
        _pay();
        VM.warp(1_099);
        VM.expectRevert(OrderBook.PickupStillOpen.selector);
        this.expire();
        VM.warp(1_100);
        VM.expectRevert(OrderBook.PickupWindowClosed.selector);
        VM.prank(BUYER);
        this.pickup();
        VM.expectRevert(OrderBook.PickupWindowClosed.selector);
        VM.prank(BUYER);
        this.cancel();
        this.expire();
        assert(book.orders[ORDER].status == OrderBook.Status.Expired);
        assert(book.rewards.campaigns[A].available == 10);
        assert(book.rewards.locks[SHOP][TAG] == 0);
        VM.expectRevert(OrderBook.InvalidOrderStatus.selector);
        this.expire();
    }
}
