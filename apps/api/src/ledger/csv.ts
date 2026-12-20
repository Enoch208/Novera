import type { accountStatement } from "./account.ts";

// Export an allowlist of contract identifiers, counts and exact amounts. Omit
// user-entered text, participants, order IDs and the per-wallet activity tags.
export function merchantCsv(statement: ReturnType<typeof accountStatement>) {
  const columns = [
    "network",
    "chain_id",
    "contract",
    "mode",
    "campaign_id",
    "funded_block",
    "through_block",
    "through_utc",
    "confirmations",
    "opt_in_unique_wallet_opens",
    "opt_in_unique_wallet_checkout_starts",
    "paid",
    "picked_up",
    "cancelled",
    "expired",
    "refunded",
    "finalized",
    "refund_withdrawals",
    "sale_withdrawals",
    "reward_withdrawals",
    "retained_sales_evm",
    "reward_spend_evm",
    "reward_cost_per_kept_order_evm_ratio",
    "retained_sales_per_reward_unit_ratio",
    "deposit_evm",
    "available_evm",
    "reserved_evm",
    "reclaimed_evm",
  ];
  const ratio = (value: { numerator: string; denominator: string } | null) =>
    value ? value.numerator + "/" + value.denominator : "";
  const rows = statement.campaigns.map((campaign) => {
    const { metrics: m, activity } = campaign;
    return [
      "Meta Earth Hub testnet",
      statement.chainId,
      statement.contract,
      statement.mode,
      campaign.campaignId,
      campaign.fundedAtBlock,
      statement.block,
      new Date(Number(statement.timestamp) * 1000).toISOString(),
      statement.confirmations,
      activity?.optInOpens,
      activity?.optInStarts,
      m.paid,
      m.pickedUp,
      m.cancelled,
      m.expired,
      m.refunded,
      m.finalized,
      m.buyerWithdrawals,
      m.sellerWithdrawals,
      m.rewardWithdrawals,
      m.retainedSales,
      m.rewardSpend,
      ratio(m.rewardCostPerKeptOrder),
      ratio(m.retainedSalesPerRewardUnit),
      campaign.deposit,
      campaign.available,
      campaign.reserved,
      campaign.reclaimed,
    ].join(",");
  });
  return [columns.join(","), ...rows, ""].join("\r\n");
}
