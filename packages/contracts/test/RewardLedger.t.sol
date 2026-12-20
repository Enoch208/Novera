// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {RewardLedger} from "../src/RewardLedger.sol";

interface Vm {
    function expectRevert(bytes4 selector) external;
}

contract RewardLedgerTest {
    using RewardLedger for RewardLedger.State;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant SHOP = "merchant";
    bytes32 private constant BUYER = "buyer";
    bytes32 private constant A = "campaign-a";
    bytes32 private constant B = "campaign-b";
    RewardLedger.State private ledger;

    function setUp() public {
        ledger.fund(A, SHOP, 20, 2, 10);
        ledger.fund(B, SHOP, 20, 2, 10);
    }

    // External calls let Foundry check reverts from internal library functions.
    function fund(bytes32 id, bytes32 scope, uint256 price, uint256 reward, uint256 amount)
        external
    {
        ledger.fund(id, scope, price, reward, amount);
    }

    function reserve(bytes32 id, bytes32 order, bytes32 buyer, uint256 payment) external {
        ledger.reserve(id, order, buyer, payment);
    }

    function release(bytes32 order) external {
        ledger.release(order);
    }

    function finalize(bytes32 order) external {
        ledger.finalize(order);
    }

    function testReleaseRestoresTheBudgetAndAllowsAnotherCampaign() public {
        ledger.reserve(A, "one", BUYER, 20);
        ledger.release("one");
        assert(ledger.orders["one"].status == RewardLedger.Status.Released);
        assert(ledger.campaigns[A].available == 10);
        assert(ledger.campaigns[A].reserved == 0);
        assert(ledger.locks[SHOP][BUYER] == 0);
        VM.expectRevert(RewardLedger.OrderAlreadyUsed.selector);
        this.reserve(B, "one", BUYER, 20);

        ledger.reserve(B, "two", BUYER, 20);
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.release("one");
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.finalize("one");
        assert(ledger.locks[SHOP][BUYER] == "two");
        assert(ledger.campaigns[B].reserved == 2);
        assert(ledger.campaigns[A].available == 10);
        uint256 earned = ledger.finalize("two");
        assert(earned == 2);
        VM.expectRevert(RewardLedger.RewardAlreadyEarned.selector);
        this.reserve(A, "three", BUYER, 20);
        assert(ledger.campaigns[A].available + ledger.campaigns[B].available == 18);
    }

    function testMismatchedLockCannotReleaseOrFinalizeAnOrder() public {
        ledger.reserve(A, "one", BUYER, 20);
        // Simulate inconsistent order and lock records to exercise the exact-ID check.
        ledger.locks[SHOP][BUYER] = "other";
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.release("one");
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.finalize("one");
        assert(ledger.locks[SHOP][BUYER] == "other");
        assert(ledger.orders["one"].status == RewardLedger.Status.Pending);
        assert(ledger.campaigns[A].reserved == 2);
    }

    function testFinalizationPermanentlyConsumesEligibility() public {
        ledger.reserve(A, "one", BUYER, 20);
        uint256 earned = ledger.finalize("one");
        assert(earned == 2);
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.finalize("one");
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.release("one");
        VM.expectRevert(RewardLedger.RewardAlreadyEarned.selector);
        this.reserve(B, "two", BUYER, 20);
        assert(ledger.campaigns[A].available == 8);
        assert(ledger.campaigns[A].reserved == 0);
        assert(ledger.campaigns[A].finalized == 2);
        assert(ledger.campaigns[B].available == 10);
        ledger.fund("other", "shop-two", 20, 2, 10);
        ledger.reserve("other", "two", BUYER, 20);
    }

    function testUnrecognizedOrdersCannotChangeBalances() public {
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.release(0);
        VM.expectRevert(RewardLedger.NoMatchingReservation.selector);
        this.finalize("unknown");
        assert(ledger.campaigns[A].available == 10);
    }

    function testFuzzBudgetConservation(uint128 amount, uint8 outcomes) public {
        uint256 reward = uint256(amount) + 1;
        uint256 deposit = 5 * reward;
        ledger.fund("shop-offer", SHOP, reward + 1, reward, deposit);
        RewardLedger.Campaign storage campaign = ledger.campaigns["shop-offer"];
        for (uint256 i = 1; i <= 5; i++) {
            ledger.reserve("shop-offer", bytes32(i), bytes32(i), reward + 1);
            assert(campaign.reserved == i * reward);
        }
        uint256 earned;
        for (uint256 i = 1; i <= 5; i++) {
            if (outcomes & 1 == 1) {
                earned += ledger.finalize(bytes32(i));
            } else {
                ledger.release(bytes32(i));
            }
            outcomes >>= 1;
            assert(campaign.finalized == earned);
            assert(campaign.reserved == (5 - i) * reward);
            assert(campaign.available + campaign.reserved + campaign.finalized == deposit);
        }
    }

    function testFirstPaymentWinsInEitherCampaignOrder() public {
        checkCompetition(A, B, BUYER);
        checkCompetition(B, A, "buyer-two");
    }

    function checkCompetition(bytes32 first, bytes32 second, bytes32 buyer) private {
        uint256 beforeFirst = ledger.campaigns[first].available;
        uint256 beforeSecond = ledger.campaigns[second].available;
        bytes32 winner = keccak256(abi.encode(first, buyer));
        bytes32 loser = keccak256(abi.encode(second, buyer));
        ledger.reserve(first, winner, buyer, 20);
        VM.expectRevert(RewardLedger.RewardPending.selector);
        this.reserve(second, loser, buyer, 20);
        assert(ledger.locks[SHOP][buyer] == winner);
        assert(ledger.orders[loser].campaignId == 0);
        assert(ledger.campaigns[first].available == beforeFirst - 2);
        assert(ledger.campaigns[second].available == beforeSecond);
    }

    function testSameBuyerCanQualifyAtAnotherMerchant() public {
        ledger.fund("other", "shop-two", 30, 3, 6);
        ledger.reserve(A, "one", BUYER, 20);
        ledger.reserve("other", "two", BUYER, 30);
        assert(ledger.campaigns[A].reserved == 2);
        assert(ledger.campaigns["other"].reserved == 3);
    }

    function testLastSlotCannotBeReservedTwice() public {
        ledger.fund("last", SHOP, 20, 2, 2);
        ledger.reserve("last", "one", BUYER, 20);
        VM.expectRevert(RewardLedger.BudgetExhausted.selector);
        this.reserve("last", "two", "buyer-two", 20);
        assert(ledger.campaigns["last"].available == 0);
        assert(ledger.campaigns["last"].reserved == 2);
        ledger.reserve(B, "two", "buyer-two", 20);
    }

    function testIdentifiersCannotBeReusedOrEmpty() public {
        VM.expectRevert(RewardLedger.MissingIdentifier.selector);
        this.fund("bad", 0, 20, 2, 10);
        VM.expectRevert(RewardLedger.MissingIdentifier.selector);
        this.fund(0, SHOP, 20, 2, 10);
        VM.expectRevert(RewardLedger.CampaignAlreadyFunded.selector);
        this.fund(A, "other-shop", 20, 3, 12);
        VM.expectRevert(RewardLedger.MissingIdentifier.selector);
        this.reserve(A, 0, BUYER, 20);
        VM.expectRevert(RewardLedger.MissingIdentifier.selector);
        this.reserve(A, "one", 0, 20);
        VM.expectRevert(RewardLedger.UnknownCampaign.selector);
        this.reserve("unknown", "one", BUYER, 20);
        ledger.reserve(A, "one", BUYER, 20);
        VM.expectRevert(RewardLedger.OrderAlreadyUsed.selector);
        this.reserve(B, "one", "buyer-two", 20);
    }

    function testFuzzExactPaymentRequired(uint256 payment) public {
        if (payment != 20) {
            VM.expectRevert(RewardLedger.IncorrectPayment.selector);
            this.reserve(A, "one", BUYER, payment);
        }
        ledger.reserve(A, "one", BUYER, 20);
        assert(ledger.campaigns[A].reserved == 2);
    }

    function testFuzzFundingRequiresWholeRewards(uint256 price, uint256 reward, uint256 amount)
        public
    {
        if (price <= reward || reward == 0 || amount == 0 || amount % reward != 0) {
            VM.expectRevert(RewardLedger.InvalidFunding.selector);
            this.fund("new", SHOP, price, reward, amount);
        } else {
            ledger.fund("new", SHOP, price, reward, amount);
            ledger.reserve("new", "one", BUYER, price);
            assert(ledger.campaigns["new"].available + ledger.campaigns["new"].reserved == amount);
        }
    }
}
