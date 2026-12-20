// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice Internal accounting for fixed rewards. The settlement contract authenticates
/// callers and supplies verified merchant scopes, buyer tags and payment amounts.
library RewardLedger {
    error MissingIdentifier();
    error CampaignAlreadyFunded();
    error InvalidFunding();
    error UnknownCampaign();
    error IncorrectPayment();
    error OrderAlreadyUsed();
    error RewardPending();
    error BudgetExhausted();

    struct Campaign {
        bytes32 merchantScope;
        uint256 price;
        uint256 reward;
        uint256 available;
        uint256 reserved;
    }

    struct Reservation {
        bytes32 campaignId;
        bytes32 buyerTag;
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
            reserved: 0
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
        if (self.orders[orderId].campaignId != 0) revert OrderAlreadyUsed();
        if (self.locks[scope][buyerTag] != 0) revert RewardPending();
        if (campaign.available < campaign.reward) revert BudgetExhausted();

        self.orders[orderId] = Reservation({campaignId: campaignId, buyerTag: buyerTag});
        self.locks[scope][buyerTag] = orderId;
        campaign.available -= campaign.reward;
        campaign.reserved += campaign.reward;
    }
}
