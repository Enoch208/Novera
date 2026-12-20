// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice Internal accounting for fixed rewards. The caller must authenticate the parties
/// and supply verified merchant scopes, buyer tags and payment amounts.
library RewardLedger {
    error MissingIdentifier();
    error CampaignAlreadyFunded();
    error InvalidFunding();
    error UnknownCampaign();
    error IncorrectPayment();
    error OrderAlreadyUsed();
    error RewardPending();
    error RewardAlreadyEarned();
    error NoMatchingReservation();
    error BudgetExhausted();

    enum Status {
        Unused,
        Pending,
        Released,
        Finalized
    }

    struct Campaign {
        bytes32 merchantScope;
        uint256 price;
        uint256 reward;
        uint256 available;
        uint256 reserved;
        uint256 finalized;
    }

    struct Reservation {
        bytes32 campaignId;
        bytes32 buyerTag;
        Status status;
    }

    struct State {
        mapping(bytes32 campaignId => Campaign) campaigns;
        mapping(bytes32 orderId => Reservation) orders;
        // A buyer can have only one qualifying order across a merchant's campaigns.
        mapping(bytes32 merchantScope => mapping(bytes32 buyerTag => bytes32 orderId)) locks;
    }

    function fund(
        State storage self,
        bytes32 campaignId,
        bytes32 merchantScope,
        uint256 price,
        uint256 reward,
        uint256 funding
    ) internal {
        if (campaignId == 0 || merchantScope == 0) revert MissingIdentifier();
        if (self.campaigns[campaignId].merchantScope != 0) revert CampaignAlreadyFunded();
        if (reward == 0 || reward >= price || funding == 0 || funding % reward != 0) {
            revert InvalidFunding();
        }
        self.campaigns[campaignId] = Campaign({
            merchantScope: merchantScope,
            price: price,
            reward: reward,
            available: funding,
            reserved: 0,
            finalized: 0
        });
    }

    function reserve(
        State storage self,
        bytes32 campaignId,
        bytes32 orderId,
        bytes32 buyerTag,
        uint256 payment
    ) internal {
        if (orderId == 0 || buyerTag == 0) revert MissingIdentifier();
        Campaign storage campaign = self.campaigns[campaignId];
        bytes32 scope = campaign.merchantScope;
        if (scope == 0) revert UnknownCampaign();
        if (payment != campaign.price) revert IncorrectPayment();
        if (self.orders[orderId].status != Status.Unused) revert OrderAlreadyUsed();
        bytes32 previous = self.locks[scope][buyerTag];
        if (previous != 0) {
            if (self.orders[previous].status == Status.Finalized) revert RewardAlreadyEarned();
            revert RewardPending();
        }
        if (campaign.available < campaign.reward) revert BudgetExhausted();

        self.orders[orderId] =
            Reservation({campaignId: campaignId, buyerTag: buyerTag, status: Status.Pending});
        self.locks[scope][buyerTag] = orderId;
        campaign.available -= campaign.reward;
        campaign.reserved += campaign.reward;
    }

    /// @dev Restore the original campaign's budget on cancellation, expiry or refund.
    function release(State storage self, bytes32 orderId) internal {
        (Reservation storage order, Campaign storage campaign) = _pending(self, orderId);
        order.status = Status.Released;
        delete self.locks[campaign.merchantScope][order.buyerTag];
        campaign.reserved -= campaign.reward;
        campaign.available += campaign.reward;
    }

    /// @dev Retain the lock permanently. Settlement credits the returned amount separately.
    function finalize(State storage self, bytes32 orderId) internal returns (uint256) {
        (Reservation storage order, Campaign storage campaign) = _pending(self, orderId);
        order.status = Status.Finalized;
        campaign.reserved -= campaign.reward;
        campaign.finalized += campaign.reward;
        return campaign.reward;
    }

    function _pending(State storage self, bytes32 orderId)
        private
        view
        returns (Reservation storage order, Campaign storage campaign)
    {
        order = self.orders[orderId];
        if (order.status != Status.Pending) revert NoMatchingReservation();
        campaign = self.campaigns[order.campaignId];
        if (self.locks[campaign.merchantScope][order.buyerTag] != orderId) {
            revert NoMatchingReservation();
        }
    }
}
