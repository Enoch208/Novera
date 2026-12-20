// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {RewardLedger} from "./RewardLedger.sol";

/// @notice Order transitions and reward accounting. The settlement contract must
/// verify permits, supply actual payment amounts and issue the resulting credits.
library OrderBook {
    using RewardLedger for RewardLedger.State;

    error InvalidTerms();
    error CampaignEnded();
    error InvalidParticipants();
    error InvalidOrderStatus();
    error BuyerOnly();
    error PickupWindowClosed();
    error PickupStillOpen();
    error SellerOnly();
    error ReturnWindowClosed();
    error ReturnWindowOpen();

    enum Status {
        Unused,
        Paid,
        Holding,
        Cancelled,
        Expired,
        Refunded,
        Finalized
    }

    struct Terms {
        address owner;
        uint64 endsAt;
        uint32 pickupSeconds;
        uint32 holdSeconds;
    }

    struct Order {
        address buyer;
        uint64 pickupBy;
        Status status;
        address referrer;
        uint64 unlockAt;
    }

    struct State {
        RewardLedger.State rewards;
        mapping(bytes32 campaignId => Terms) terms;
        mapping(bytes32 orderId => Order) orders;
    }

    function createCampaign(
        State storage self,
        bytes32 campaignId,
        bytes32 merchantScope,
        Terms memory terms,
        uint256 price,
        uint256 reward,
        uint256 funding
    ) internal {
        if (
            terms.owner == address(0) || terms.endsAt <= block.timestamp || terms.pickupSeconds == 0
                || terms.holdSeconds == 0
                || uint256(terms.endsAt) + terms.pickupSeconds + terms.holdSeconds
                    > type(uint64).max
        ) revert InvalidTerms();
        self.rewards.fund(campaignId, merchantScope, price, reward, funding);
        self.terms[campaignId] = terms;
    }

    function pay(
        State storage self,
        bytes32 campaignId,
        bytes32 orderId,
        bytes32 buyerTag,
        address referrer,
        uint256 payment
    ) internal {
        Terms storage terms = self.terms[campaignId];
        if (terms.owner == address(0)) revert RewardLedger.UnknownCampaign();
        if (block.timestamp >= terms.endsAt) revert CampaignEnded();
        if (
            referrer == address(0) || referrer == msg.sender || referrer == terms.owner
                || msg.sender == terms.owner
        ) revert InvalidParticipants();

        self.rewards.reserve(campaignId, orderId, buyerTag, payment);
        self.orders[orderId] = Order({
            buyer: msg.sender,
            pickupBy: uint64(block.timestamp) + terms.pickupSeconds,
            status: Status.Paid,
            referrer: referrer,
            unlockAt: 0
        });
    }

    function confirmPickup(State storage self, bytes32 orderId) internal {
        Order storage order = _awaitingPickup(self, orderId);
        bytes32 campaignId = self.rewards.orders[orderId].campaignId;
        order.unlockAt = uint64(block.timestamp) + self.terms[campaignId].holdSeconds;
        order.status = Status.Holding;
    }

    function cancel(State storage self, bytes32 orderId) internal {
        Order storage order = _awaitingPickup(self, orderId);
        order.status = Status.Cancelled;
        self.rewards.release(orderId);
    }

    function expirePickup(State storage self, bytes32 orderId) internal {
        Order storage order = self.orders[orderId];
        if (order.status != Status.Paid) revert InvalidOrderStatus();
        if (block.timestamp < order.pickupBy) revert PickupStillOpen();
        order.status = Status.Expired;
        self.rewards.release(orderId);
    }

    function refund(State storage self, bytes32 orderId) internal {
        Order storage order = self.orders[orderId];
        if (order.status != Status.Holding) revert InvalidOrderStatus();
        bytes32 campaignId = self.rewards.orders[orderId].campaignId;
        if (msg.sender != self.terms[campaignId].owner) revert SellerOnly();
        if (block.timestamp >= order.unlockAt) revert ReturnWindowClosed();
        order.status = Status.Refunded;
        self.rewards.release(orderId);
    }

    /// @dev Anyone can finalize a mature order. The referrer stays fixed at payment.
    function finalize(State storage self, bytes32 orderId) internal returns (uint256 reward) {
        Order storage order = self.orders[orderId];
        if (order.status != Status.Holding) revert InvalidOrderStatus();
        if (block.timestamp < order.unlockAt) revert ReturnWindowOpen();
        order.status = Status.Finalized;
        return self.rewards.finalize(orderId);
    }

    function _awaitingPickup(State storage self, bytes32 orderId)
        private
        view
        returns (Order storage order)
    {
        order = self.orders[orderId];
        if (order.status != Status.Paid) revert InvalidOrderStatus();
        if (msg.sender != order.buyer) revert BuyerOnly();
        if (block.timestamp >= order.pickupBy) revert PickupWindowClosed();
    }
}
