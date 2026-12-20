import { CheckoutIssue, StaleLedger, rejected } from "./wallet";

const messages: Record<string, string> = {
  LINK_UNKNOWN:
    "This link is no longer available. Refresh your links or ask the shop for a new invitation.",
  INTENT_UNKNOWN: "This attempt is unavailable for the connected wallet.",
  TRANSACTION_MISMATCH:
    "This transaction doesn’t match the request. Check your wallet history before sending funds.",
  ORDER_CONFIRMING: "This order hasn’t reached the required confirmations. Check again shortly.",
  ORDER_UNKNOWN: "This order is unavailable for the connected wallet.",
  CAMPAIGN_UNKNOWN: "This offer is unavailable for the connected wallet.",
  PICKUP_NOT_OPEN: "The pickup window has closed. Refresh to check the order.",
  LEDGER_UNAVAILABLE: "We couldn’t verify your balances. Try again shortly.",
  CHAIN_UNAVAILABLE: "ME Hub is unavailable. Try again shortly.",
  NO_WALLET:
    "Open this page in a browser with an EVM wallet. Copy the link to continue on another device.",
  WRONG_CHAIN: "Switch your wallet to ME Hub testnet (chain 400), then try again.",
  ACCOUNT_CHANGED: "The selected account changed. Reconnect the original wallet to continue.",
  INVALID_ORIGIN:
    "This preview doesn’t match the configured checkout address. Open the original link.",
  SIGN_IN_REQUIRED: "Your session ended. Connect your wallet again.",
  INVALID_CSRF: "The wallet session changed. Connect again to continue.",
  INVALID_CHALLENGE: "The sign-in request didn’t match this site. Refresh and try again.",
  RATE_LIMITED: "Too many requests. Wait a few minutes and try again.",
  SETTLEMENT_MISMATCH:
    "The transaction doesn’t match the offer. Refresh to check the current terms.",
  STORAGE_UNAVAILABLE:
    "Allow storage for this tab so you can recover the payment if the wallet closes.",
  INSUFFICIENT_FUNDS: "Your test balance must cover the amount and the network fee.",
  PERMIT_EXPIRED: "The quote expired. Check the terms and request a fresh quote.",
  REWARD_PENDING: "A previous order is still open at this shop. Finish it before trying again.",
  REWARD_ALREADY_EARNED: "This shop already rewarded a purchase from this wallet.",
  SELF_REFERRAL: "The merchant, referrer and buyer must be different people.",
  CAMPAIGN_ENDED: "This offer has ended.",
  BUDGET_EXHAUSTED: "All the rewards for this offer are taken.",
  TERMS_CHANGED: "The offer has changed. Reopen the link to review the new terms.",
  ME_ID_INACTIVE: "This ME ID is inactive on Hub testnet. Check its status before trying again.",
  ME_ID_MISSING: "This wallet isn’t linked to an ME ID. Use a linked account.",
  ME_ID_MISMATCH: "The link to your ME ID could not be verified. Check the account in your wallet.",
  ME_ID_UNAVAILABLE: "We couldn’t check ME ID. No payment was requested.",
  ME_ID_MALFORMED: "ME Hub returned an incomplete ID record. Please try again later.",
  ENROLLMENT_CHANGED: "The referral details changed. Ask for a new link.",
  CALL_REVERTED: "The contract declined this request. Refresh the offer to check availability.",
  ACTION_REVERTED:
    "The update reverted. Check the order again before retrying. Network fees may still apply.",
  REVERTED:
    "The transaction reverted. The contract didn’t take the payment. Network fees may still apply.",
  FEE_CHANGED: "The estimated network fee increased. Review the new total before approving.",
  CHECKOUT_UNAVAILABLE: "Checkout is temporarily unavailable. Please try again.",
};
export function explain(error: unknown, meId: boolean) {
  if (error instanceof StaleLedger && error.lastBlock)
    return (
      "Balances are unavailable. The last verified block was " +
      error.lastBlock +
      ". Refresh to check for updates."
    );
  if (rejected(error)) return "You declined the wallet request. You can try again.";
  if (error instanceof CheckoutIssue) {
    if (error.message === "REWARD_ALREADY_EARNED" && meId)
      return "This shop already rewarded a purchase linked to your ME ID.";
    return (
      messages[error.message] ??
      "The request couldn’t be completed. Refresh the page to check the current offer."
    );
  }
  return "We couldn’t reach your wallet or ME Hub. Check the connection and try again.";
}
