// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {OrderBook} from "./OrderBook.sol";
import {RewardLedger} from "./RewardLedger.sol";
import {PermitVerifier} from "./PermitVerifier.sol";

/// @notice Native-asset checkout. Only the credited recipient can withdraw a payout.
contract NoveraSettlement is PermitVerifier, ReentrancyGuard {
    using OrderBook for OrderBook.State;

    error CampaignClosed();
    error CampaignStillOpen();
    error NothingAvailable();
    error NotPayee();
    error TransferFailed();

    enum CreditKind {
        BuyerRefund,
        SaleProceeds,
        ReferralReward,
        BudgetReclaim
    }

    struct Credit {
        address payee;
        CreditKind kind;
        uint256 amount;
    }

    OrderBook.State private book;
    mapping(bytes32 campaignId => bytes32) public termsHashOf;
    mapping(bytes32 campaignId => bool) public closed;
    mapping(bytes32 campaignId => uint256) public reclaimed;
    mapping(bytes32 allocationId => Credit) public credits;
    mapping(address payee => uint256) public claimable;
    uint256 public rewardLiability;
    uint256 public paymentEscrow;
    uint256 public creditLiability;

    event CampaignFunded(
        bytes32 indexed campaignId, address indexed owner, bytes32 termsHash, uint256 funding
    );
    event OrderPaid(
        bytes32 indexed orderId,
        bytes32 indexed campaignId,
        address indexed buyer,
        address referrer,
        bytes32 linkCommitment,
        uint256 price,
        uint256 reward,
        uint64 pickupBy
    );
    event PickupConfirmed(bytes32 indexed orderId, address indexed buyer, uint64 unlockAt);
    event OrderResolved(bytes32 indexed orderId, address indexed actor, OrderBook.Status status);
    event CampaignEnded(bytes32 indexed campaignId, address indexed actor);
    // The source is an order except for BudgetReclaim, where it is a campaign.
    event CreditIssued(
        bytes32 indexed allocationId,
        bytes32 indexed sourceId,
        address indexed payee,
        CreditKind kind,
        uint256 amount
    );
    event Withdrawal(
        bytes32 indexed allocationId, address indexed payee, CreditKind kind, uint256 amount
    );

    constructor(address signer, Mode eligibilityMode) PermitVerifier(signer, eligibilityMode) {}

    function campaign(bytes32 id)
        external
        view
        returns (OrderBook.Terms memory, RewardLedger.Campaign memory)
    {
        return (book.terms[id], book.rewards.campaigns[id]);
    }

    function order(bytes32 id) external view returns (OrderBook.Order memory, bytes32 campaignId) {
        return (book.orders[id], book.rewards.orders[id].campaignId);
    }

    function rewardStatus(bytes32 scope, bytes32 buyerTag)
        external
        view
        returns (RewardLedger.Status)
    {
        return book.rewards.orders[book.rewards.locks[scope][buyerTag]].status;
    }

    function createCampaign(
        CampaignTerms calldata t,
        MerchantPermit calldata p,
        bytes calldata signature
    ) external payable nonReentrant {
        _authorizeCampaign(t, p, signature);
        OrderBook.Terms memory terms = OrderBook.Terms({
            owner: t.owner,
            endsAt: t.endsAt,
            pickupSeconds: t.pickupSeconds,
            holdSeconds: t.holdSeconds
        });
        book.createCampaign(t.campaignId, t.merchantScope, terms, t.price, t.reward, msg.value);
        termsHashOf[t.campaignId] = p.termsHash;
        rewardLiability += msg.value;
        emit CampaignFunded(t.campaignId, t.owner, p.termsHash, msg.value);
    }

    function pay(OrderPermit calldata p, bytes calldata signature) external payable nonReentrant {
        if (closed[p.campaignId]) revert CampaignClosed();
        RewardLedger.Campaign storage offer = book.rewards.campaigns[p.campaignId];
        if (offer.merchantScope == 0) revert RewardLedger.UnknownCampaign();
        if (
            termsHashOf[p.campaignId] != p.termsHash || offer.price != p.price
                || offer.reward != p.reward || offer.merchantScope != p.merchantScope
        ) {
            revert InvalidPermit();
        }
        _authorizeOrder(p, signature);
        book.pay(p.campaignId, p.orderId, p.buyerTag, p.referrer, msg.value);
        paymentEscrow += msg.value;
        emit OrderPaid(
            p.orderId,
            p.campaignId,
            msg.sender,
            p.referrer,
            p.linkCommitment,
            msg.value,
            p.reward,
            book.orders[p.orderId].pickupBy
        );
    }

    function confirmPickup(bytes32 orderId) external nonReentrant {
        book.confirmPickup(orderId);
        emit PickupConfirmed(orderId, msg.sender, book.orders[orderId].unlockAt);
    }

    function cancel(bytes32 orderId) external nonReentrant {
        book.cancel(orderId);
        _refundBuyer(orderId);
    }

    function expirePickup(bytes32 orderId) external nonReentrant {
        book.expirePickup(orderId);
        _refundBuyer(orderId);
    }

    function refund(bytes32 orderId) external nonReentrant {
        book.refund(orderId);
        _refundBuyer(orderId);
    }

    function _refundBuyer(bytes32 orderId) private {
        OrderBook.Order storage purchase = book.orders[orderId];
        uint256 price = book.rewards.campaigns[book.rewards.orders[orderId].campaignId].price;
        paymentEscrow -= price;
        _credit(orderId, CreditKind.BuyerRefund, purchase.buyer, price);
        emit OrderResolved(orderId, msg.sender, purchase.status);
    }

    function finalize(bytes32 orderId) external nonReentrant {
        uint256 reward = book.finalize(orderId);
        bytes32 campaignId = book.rewards.orders[orderId].campaignId;
        uint256 price = book.rewards.campaigns[campaignId].price;
        paymentEscrow -= price;
        rewardLiability -= reward;
        _credit(orderId, CreditKind.SaleProceeds, book.terms[campaignId].owner, price);
        _credit(orderId, CreditKind.ReferralReward, book.orders[orderId].referrer, reward);
        emit OrderResolved(orderId, msg.sender, OrderBook.Status.Finalized);
    }

    function close(bytes32 campaignId) external nonReentrant {
        OrderBook.Terms storage terms = book.terms[campaignId];
        if (terms.owner == address(0)) revert RewardLedger.UnknownCampaign();
        if (closed[campaignId]) revert CampaignClosed();
        if (msg.sender != terms.owner && block.timestamp < terms.endsAt) {
            revert OrderBook.SellerOnly();
        }
        closed[campaignId] = true;
        emit CampaignEnded(campaignId, msg.sender);
    }

    function reclaimAvailable(bytes32 campaignId) external nonReentrant {
        if (msg.sender != book.terms[campaignId].owner) revert OrderBook.SellerOnly();
        if (!closed[campaignId]) revert CampaignStillOpen();
        RewardLedger.Campaign storage offer = book.rewards.campaigns[campaignId];
        uint256 amount = offer.available;
        if (amount == 0) revert NothingAvailable();
        offer.available = 0;
        reclaimed[campaignId] += amount;
        rewardLiability -= amount;
        _credit(campaignId, CreditKind.BudgetReclaim, msg.sender, amount);
    }

    function _credit(bytes32 sourceId, CreditKind kind, address payee, uint256 amount) private {
        // A later refund can restore funds to an already reclaimed campaign.
        uint256 sequence = kind == CreditKind.BudgetReclaim ? reclaimed[sourceId] : 0;
        bytes32 allocationId = keccak256(abi.encode(sourceId, kind, sequence));
        credits[allocationId] = Credit({payee: payee, kind: kind, amount: amount});
        claimable[payee] += amount;
        creditLiability += amount;
        emit CreditIssued(allocationId, sourceId, payee, kind, amount);
    }

    function withdraw(bytes32 allocationId) external nonReentrant {
        Credit memory credit = credits[allocationId];
        if (credit.payee != msg.sender) revert NotPayee();
        delete credits[allocationId];
        claimable[msg.sender] -= credit.amount;
        creditLiability -= credit.amount;
        (bool ok,) = payable(msg.sender).call{value: credit.amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawal(allocationId, msg.sender, credit.kind, credit.amount);
    }
}
