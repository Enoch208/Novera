// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

abstract contract PermitVerifier is EIP712 {
    error InvalidSigner();
    error InvalidPermit();
    error PermitExpired();
    error NonceAlreadyUsed();
    error WrongCaller();
    error WrongScope();

    enum Mode {
        Wallet,
        MeId
    }

    struct CampaignTerms {
        bytes32 campaignId;
        bytes32 itemCommitment;
        address owner;
        bytes32 merchantScope;
        uint8 mode;
        uint256 price;
        uint256 reward;
        uint64 endsAt;
        uint32 pickupSeconds;
        uint32 holdSeconds;
        uint16 policyVersion;
    }

    struct MerchantPermit {
        address owner;
        bytes32 merchantScope;
        uint8 mode;
        bytes32 termsHash;
        uint256 fundingAmount;
        bytes32 nonce;
        uint64 deadline;
    }

    struct OrderPermit {
        bytes32 orderId;
        bytes32 campaignId;
        bytes32 termsHash;
        bytes32 merchantScope;
        address buyer;
        bytes32 buyerTag;
        address referrer;
        bytes32 linkCommitment;
        uint256 price;
        uint256 reward;
        bytes32 nonce;
        uint64 deadline;
    }

    bytes32 private constant TERMS_TYPEHASH = keccak256(
        "CampaignTerms(bytes32 campaignId,bytes32 itemCommitment,address owner,bytes32 merchantScope,uint8 mode,uint256 price,uint256 reward,uint64 endsAt,uint32 pickupSeconds,uint32 holdSeconds,uint16 policyVersion)"
    );
    bytes32 private constant MERCHANT_TYPEHASH = keccak256(
        "MerchantPermit(address owner,bytes32 merchantScope,uint8 mode,bytes32 termsHash,uint256 fundingAmount,bytes32 nonce,uint64 deadline)"
    );
    bytes32 private constant ORDER_TYPEHASH = keccak256(
        "OrderPermit(bytes32 orderId,bytes32 campaignId,bytes32 termsHash,bytes32 merchantScope,address buyer,bytes32 buyerTag,address referrer,bytes32 linkCommitment,uint256 price,uint256 reward,bytes32 nonce,uint64 deadline)"
    );

    address public immutable PERMIT_SIGNER;
    Mode public immutable MODE;
    mapping(bytes32 nonce => bool) public nonceUsed;
    mapping(address owner => bytes32 scope) public merchantScopeOf;

    constructor(address signer, Mode eligibilityMode) EIP712("Novera", "1") {
        if (signer == address(0)) revert InvalidSigner();
        PERMIT_SIGNER = signer;
        MODE = eligibilityMode;
    }

    // All fields are static ABI types, so the tuple encodes inline after the type hash.
    function hashCampaignTerms(CampaignTerms calldata terms) public pure returns (bytes32) {
        return keccak256(abi.encode(TERMS_TYPEHASH, terms));
    }

    function merchantDigest(MerchantPermit calldata permit) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(MERCHANT_TYPEHASH, permit)));
    }

    function orderDigest(OrderPermit calldata permit) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ORDER_TYPEHASH, permit)));
    }

    function _authorizeCampaign(
        CampaignTerms calldata terms,
        MerchantPermit calldata permit,
        bytes calldata signature
    ) internal {
        if (msg.sender != permit.owner) revert WrongCaller();
        if (
            terms.owner != permit.owner || terms.merchantScope != permit.merchantScope
                || terms.mode != permit.mode || permit.mode != uint8(MODE)
                || terms.itemCommitment == 0 || terms.policyVersion != 1
                || permit.termsHash != hashCampaignTerms(terms) || permit.fundingAmount != msg.value
        ) revert InvalidPermit();
        bytes32 scope = permit.merchantScope;
        bytes32 previous = merchantScopeOf[msg.sender];
        if (scope == 0 || (previous != 0 && previous != scope)) revert WrongScope();
        if (MODE == Mode.Wallet && scope != keccak256(abi.encode(msg.sender))) revert WrongScope();
        _consume(permit.nonce, permit.deadline, merchantDigest(permit), signature);
        if (previous == 0) merchantScopeOf[msg.sender] = scope;
    }

    function _authorizeOrder(OrderPermit calldata permit, bytes calldata signature) internal {
        if (msg.sender != permit.buyer) revert WrongCaller();
        if (permit.linkCommitment == 0 || permit.price != msg.value) revert InvalidPermit();
        if (
            MODE == Mode.Wallet
                && permit.buyerTag != keccak256(abi.encode(permit.merchantScope, msg.sender))
        ) {
            revert WrongScope();
        }
        _consume(permit.nonce, permit.deadline, orderDigest(permit), signature);
    }

    function _consume(bytes32 nonce, uint64 deadline, bytes32 digest, bytes calldata signature)
        private
    {
        if (nonce == 0) revert InvalidPermit();
        if (block.timestamp >= deadline) revert PermitExpired();
        if (nonceUsed[nonce]) revert NonceAlreadyUsed();
        if (ECDSA.recover(digest, signature) != PERMIT_SIGNER) revert InvalidSigner();
        nonceUsed[nonce] = true;
    }
}
